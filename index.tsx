
import React, { useState, useMemo, useEffect, FC, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import ReactDOM from 'react-dom/client';
import { Department, Employee, Task, Project, Goal, Evaluation } from './types';
import { getProjects, getDepartments, getEmployees, addProject, updateProject, deleteProject, addTask, updateTask, deleteTask, updateProjects, updateTaskPositions, hasAdminPassword, verifyAdminPassword, addDepartment, deleteDepartment, addEmployee, deleteEmployee, getGoals, addGoal, updateGoal, deleteGoal, getEvaluations, saveEvaluation, getFavicon, saveFavicon, getPrintLogo, savePrintLogo } from './services/apiService';
import { addDays, getDaysBetween, formatDate } from './utils/dateUtils';
import { ChevronLeftIcon, ChevronRightIcon, CalendarIcon, FilterIcon, PlusIcon, FolderIcon, ChevronDownIcon, XMarkIcon, PencilIcon, TrashIcon, GripVerticalIcon, SunIcon, MoonIcon } from './components/icons';

import './index.css'; 

import { io } from 'socket.io-client';

// Settings Constants Keys
const SETTINGS_KEY = 'gantt-ui-settings-v2';
const GANTT_COLUMN_WIDTHS_KEY = 'ganttColumnWidths';
const EXPANDED_PROJECTS_KEY = 'ganttExpandedProjects';
const MIN_DAYS_IN_VIEW = 30;
const MIN_COLUMN_WIDTH = 50;
const VIEW_MODE_KEY = 'ganttViewMode';

// 플래너 보기 모드: 타임라인 한 칸이 하루/한 주/한 달
type PlannerViewMode = 'day' | 'week' | 'month';
type TimelineColumn = { start: Date; days: number };

// 보기 모드별 '하루당 픽셀'. 막대 위치는 항상 이 값으로 계산되므로 날짜가 정확히 맞는다.
const pxPerDayFor = (mode: PlannerViewMode, dayWidth: number) =>
    mode === 'day' ? dayWidth
    : mode === 'week' ? Math.max(56, dayWidth * 1.9) / 7
    : Math.max(76, dayWidth * 2.6) / 30.4375;

// 주/월 보기는 시작일을 주(일요일)·월 경계에 맞춘다
const snapToViewMode = (date: Date, mode: PlannerViewMode) => {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    if (mode === 'week') d.setDate(d.getDate() - d.getDay());
    else if (mode === 'month') d.setDate(1);
    return d;
};

// 날짜 목록을 보기 모드 단위(일/주/월)로 묶어 타임라인 칸을 만든다
const buildTimelineColumns = (dates: Date[], mode: PlannerViewMode): TimelineColumn[] => {
    if (mode === 'day') return dates.map(d => ({ start: d, days: 1 }));
    const cols: TimelineColumn[] = [];
    for (const d of dates) {
        const last = cols[cols.length - 1];
        const sameGroup = !!last && (mode === 'week'
            ? getDaysBetween(last.start, d) <= 7
            : last.start.getFullYear() === d.getFullYear() && last.start.getMonth() === d.getMonth());
        if (sameGroup) last.days++;
        else cols.push({ start: d, days: 1 });
    }
    return cols;
};

const columnLabels = (col: TimelineColumn, mode: PlannerViewMode) => {
    if (mode === 'day') return { top: col.start.toLocaleString('ko-KR', { weekday: 'short' }), bottom: String(col.start.getDate()) };
    if (mode === 'week') {
        const end = addDays(col.start, col.days - 1);
        return { top: `${col.start.getMonth() + 1}월`, bottom: `${col.start.getDate()}~${end.getDate()}` };
    }
    return { top: String(col.start.getFullYear()), bottom: `${col.start.getMonth() + 1}월` };
};

const columnHasToday = (col: TimelineColumn, todayString: string) =>
    todayString >= formatDate(col.start) && todayString <= formatDate(addDays(col.start, col.days - 1));

// 업로드한 이미지를 캔버스로 축소해 data URL 로 변환
// square=true 면 정사각 캔버스 중앙 배치(파비콘), false 면 비율 그대로 축소(인쇄 로고)
const fileToResizedDataUrl = (file: File, maxW: number, maxH: number, square: boolean) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
    reader.onload = () => {
        const raw = reader.result as string;
        if (file.type === 'image/svg+xml') { resolve(raw); return; }   // SVG는 벡터라 원본 유지
        const img = new Image();
        img.onerror = () => reject(new Error('이미지를 해석할 수 없습니다.'));
        img.onload = () => {
            const scale = Math.min(maxW / img.width, maxH / img.height, square ? Infinity : 1);
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const canvas = document.createElement('canvas');
            canvas.width = square ? maxW : w;
            canvas.height = square ? maxH : h;
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve(raw); return; }
            if (square) ctx.drawImage(img, (maxW - w) / 2, (maxH - h) / 2, w, h);
            else ctx.drawImage(img, 0, 0, w, h);
            resolve(canvas.toDataURL('image/png'));
        };
        img.src = raw;
    };
    reader.readAsDataURL(file);
});

// 서버에 저장된 파비콘을 <head>의 링크에 반영 (null이면 기본 아이콘)
const applyFavicon = (dataUrl: string | null) => {
    let link = document.getElementById('app-favicon') as HTMLLinkElement | null;
    if (!link) {
        link = document.createElement('link');
        link.id = 'app-favicon';
        link.rel = 'icon';
        document.head.appendChild(link);
    }
    if (dataUrl) {
        const mime = dataUrl.slice(5, dataUrl.indexOf(';'));
        link.type = mime;
        link.href = dataUrl;
    } else {
        link.type = 'image/svg+xml';
        link.href = '/vite.svg';
    }
};

interface UISettings {
    dayWidth: number;
    rowHeight: number;
    projectBarHeight: number;
    taskBarHeight: number;
    fontSize: number;
    headerFontSize: number;
}

const DEFAULT_SETTINGS: UISettings = {
    dayWidth: 30,
    rowHeight: 35,
    projectBarHeight: 36,
    taskBarHeight: 26,
    fontSize: 13,
    headerFontSize: 12,
};

const DEFAULT_COLUMN_WIDTHS = {
    project: 220,
    department: 100,
    author: 100,
    progress: 100,
};

// --- Custom Icons ---
const CogIcon = ({ className }: { className?: string }) => (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={className}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.592c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138.75-.43-.99l-1.004-.828a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.281z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
);

const PrinterIcon = ({ className }: { className?: string }) => (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={className}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0110.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0l.229 2.523a1.125 1.125 0 01-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0021 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 00-1.913-.247M6.34 18H5.25A2.25 2.25 0 013 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 011.913-.247m10.5 0a48.536 48.536 0 00-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18 10.5h.008v.008H18V10.5zm-3 0h.008v.008H15V10.5z" />
    </svg>
);

const ChartBarIcon = ({ className }: { className?: string }) => (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={className}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
    </svg>
);

const Resizer: FC<{ onMouseDown: (e: React.MouseEvent) => void }> = ({ onMouseDown }) => (
    <div onMouseDown={onMouseDown} onClick={e => e.stopPropagation()} className="absolute top-0 right-0 h-full w-2.5 cursor-col-resize group z-20 flex justify-center items-center">
        <div className="w-px h-2/3 bg-transparent group-hover:bg-gray-500 transition-colors duration-200"></div>
    </div>
);

const Tooltip: FC<{ content: React.ReactNode; children: React.ReactNode }> = ({ content, children }) => {
    const [visible, setVisible] = useState(false);
    const [position, setPosition] = useState({ x: 0, y: 0 });
    const handleMouseMove = (e: React.MouseEvent) => setPosition({ x: e.clientX, y: e.clientY });
    const handleMouseEnter = (e: React.MouseEvent) => { setPosition({ x: e.clientX, y: e.clientY }); setVisible(true); };
    const handleMouseLeave = () => setVisible(false);
    const handleTouchStart = (e: React.TouchEvent) => { const touch = e.touches[0]; setPosition({ x: touch.clientX, y: touch.clientY }); setVisible(!visible); };

    return (
        <div className="w-full h-full" onMouseEnter={handleMouseEnter} onMouseMove={handleMouseMove} onMouseLeave={handleMouseLeave} onTouchStart={handleTouchStart}>
            {children}
            {visible && createPortal(
                <div className="fixed top-0 left-0 pointer-events-none z-[9999] bg-white/95 dark:bg-gray-900/95 backdrop-blur-md text-gray-900 dark:text-white text-xs rounded-md py-3 px-4 shadow-2xl border border-gray-200 dark:border-gray-700 transition-opacity duration-200"
                    style={{ transform: `translate(${Math.min(window.innerWidth - 280, position.x + 15)}px, ${Math.min(window.innerHeight - 150, position.y + 15)}px)`, width: 'max-content', maxWidth: '280px' }}>
                    {content}
                </div>, document.body
            )}
        </div>
    );
};

const ModalBase: FC<{ isOpen: boolean; onClose: () => void; children: React.ReactNode; title?: string }> = ({ isOpen, onClose, children, title }) => {
    if (!isOpen) return null;
    return (
        <div className="fixed inset-0 bg-black/30 dark:bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center z-[100] p-0 sm:p-4 transition-all" onClick={onClose}>
            <div className="bg-white dark:bg-gray-800 rounded-t-2xl sm:rounded-lg shadow-2xl p-6 w-full max-w-md max-h-[85vh] overflow-y-auto border border-gray-200 dark:border-gray-700 custom-scrollbar transition-colors" onClick={e => e.stopPropagation()}>
                {title && (
                    <div className="flex justify-between items-center mb-6">
                        <h3 className="text-xl font-bold text-gray-900 dark:text-white">{title}</h3>
                        <button onClick={onClose} className="text-gray-400 hover:text-gray-900 dark:hover:text-white p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"><XMarkIcon className="h-6 w-6" /></button>
                    </div>
                )}
                {children}
            </div>
        </div>
    );
};

const SliderField: FC<{ label: string; value: number; min: number; max: number; onChange: (v: number) => void; colorClass: string; unit?: string }> = ({ label, value, min, max, onChange, colorClass, unit = 'px' }) => {
    const [localValue, setLocalValue] = useState(value);
    useEffect(() => { setLocalValue(value); }, [value]);

    return (
        <div className="space-y-2">
            <div className="flex justify-between text-sm">
                <label className="text-gray-600 dark:text-gray-300 font-medium">{label}</label>
                <span className={`${colorClass} font-mono font-black`}>{localValue}{unit}</span>
            </div>
            <input 
                type="range" 
                min={min} 
                max={max} 
                value={localValue} 
                onInput={(e) => setLocalValue(parseInt((e.target as HTMLInputElement).value))}
                onChange={(e) => onChange(parseInt((e.target as HTMLInputElement).value))} 
                className="w-full accent-indigo-500 bg-gray-200 dark:bg-gray-700 h-1.5 rounded-lg appearance-none cursor-pointer" 
            />
        </div>
    );
};

interface SettingsModalProps {
    isOpen: boolean;
    onClose: () => void;
    settings: UISettings;
    setSettings: (s: UISettings) => void;
    departments: Department[];
    employees: Employee[];
    onAddDepartment: (name: string) => void;
    onDeleteDepartment: (id: string) => void;
    onAddEmployee: (name: string, deptId: string) => void;
    onDeleteEmployee: (id: string) => void;
}

const SettingsModal: FC<SettingsModalProps> = ({ isOpen, onClose, settings, setSettings, departments, employees, onAddDepartment, onDeleteDepartment, onAddEmployee, onDeleteEmployee }) => {
    const update = useCallback((key: keyof UISettings, val: any) => setSettings({ ...settings, [key]: val }), [settings, setSettings]);
    const [activeTab, setActiveTab] = useState<'general' | 'data'>('general');

    // Data Management State
    const [newDeptName, setNewDeptName] = useState('');
    const [newEmpName, setNewEmpName] = useState('');
    const [newEmpDeptId, setNewEmpDeptId] = useState('');

    // 파비콘 설정
    const [favicon, setFavicon] = useState<string | null>(null);
    const [faviconBusy, setFaviconBusy] = useState(false);
    const faviconInputRef = useRef<HTMLInputElement>(null);

    // 인쇄용 로고 (일정표 머리글)
    const [printLogo, setPrintLogo] = useState<string | null>(null);
    const [logoBusy, setLogoBusy] = useState(false);
    const logoInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (departments.length > 0) setNewEmpDeptId(departments[0].id);
    }, [isOpen, departments]);

    useEffect(() => {
        if (isOpen) {
            getFavicon().then(r => setFavicon(r.dataUrl)).catch(e => console.error('파비콘 로드 실패', e));
            getPrintLogo().then(r => setPrintLogo(r.dataUrl)).catch(e => console.error('로고 로드 실패', e));
        }
    }, [isOpen]);

    const handleFaviconFile = async (file: File) => {
        if (!file.type.startsWith('image/')) { alert('이미지 파일만 업로드할 수 있습니다.'); return; }
        if (file.size > 2 * 1024 * 1024) { alert('2MB 이하의 이미지를 사용해주세요.'); return; }
        setFaviconBusy(true);
        try {
            const dataUrl = await fileToResizedDataUrl(file, 64, 64, true);   // 정사각 64px
            await saveFavicon(dataUrl);
            setFavicon(dataUrl);
            applyFavicon(dataUrl);
        } catch (e: any) {
            console.error(e);
            alert('파비콘 설정 실패: ' + (e?.message || e));
        } finally { setFaviconBusy(false); }
    };

    const handleFaviconReset = async () => {
        setFaviconBusy(true);
        try {
            await saveFavicon(null);
            setFavicon(null);
            applyFavicon(null);
        } catch (e: any) { console.error(e); alert('초기화 실패: ' + (e?.message || e)); }
        finally { setFaviconBusy(false); }
    };

    const handleLogoFile = async (file: File) => {
        if (!file.type.startsWith('image/')) { alert('이미지 파일만 업로드할 수 있습니다.'); return; }
        if (file.size > 4 * 1024 * 1024) { alert('4MB 이하의 이미지를 사용해주세요.'); return; }
        setLogoBusy(true);
        try {
            // 인쇄 품질을 위해 비율 그대로 최대 900x360px 로 저장
            const dataUrl = await fileToResizedDataUrl(file, 900, 360, false);
            await savePrintLogo(dataUrl);
            setPrintLogo(dataUrl);
        } catch (e: any) {
            console.error(e);
            alert('로고 설정 실패: ' + (e?.message || e));
        } finally { setLogoBusy(false); }
    };

    const handleLogoReset = async () => {
        setLogoBusy(true);
        try {
            await savePrintLogo(null);
            setPrintLogo(null);
        } catch (e: any) { console.error(e); alert('초기화 실패: ' + (e?.message || e)); }
        finally { setLogoBusy(false); }
    };

    const copySql = () => {
        const sql = `
-- MySQL Database Setup Script
-- 데이터베이스 스키마 생성 (이미 존재하면 건너뜀)

CREATE TABLE IF NOT EXISTS projects (
    id VARCHAR(255) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    position INT DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS departments (
    id VARCHAR(255) PRIMARY KEY,
    name VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
    id VARCHAR(255) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    department_id VARCHAR(255),
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id VARCHAR(255) PRIMARY KEY,
    project_id VARCHAR(255),
    name VARCHAR(255) NOT NULL,
    start_date DATE,
    end_date DATE,
    color VARCHAR(50),
    employee_id VARCHAR(255),
    progress INT DEFAULT 0,
    description TEXT,
    position INT DEFAULT 0,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
    \`key\` VARCHAR(255) PRIMARY KEY,
    value JSON
);

-- 초기 마이그레이션 (컬럼이 없을 경우 추가)
-- MySQL에서는 IF NOT EXISTS 구문이 ALTER TABLE 컬럼 추가에 직접 지원되지 않으므로 
-- 프로시저를 사용하거나 수동으로 확인해야 합니다. 아래는 참고용입니다.
-- ALTER TABLE projects ADD COLUMN position INT DEFAULT 0;
`;
        navigator.clipboard.writeText(sql);
        alert('MySQL용 SQL 스크립트가 복사되었습니다.\n\n데이터베이스 관리 도구(Workbench, DBeaver 등)에서 실행하세요.');
    };

    const handleAddDept = (e: React.FormEvent) => {
        e.preventDefault();
        if (newDeptName.trim()) {
            onAddDepartment(newDeptName.trim());
            setNewDeptName('');
        }
    };

    const handleAddEmp = (e: React.FormEvent) => {
        e.preventDefault();
        if (!newEmpDeptId) {
            alert('부서를 먼저 추가한 뒤 직원을 등록하세요.');
            return;
        }
        if (newEmpName.trim()) {
            onAddEmployee(newEmpName.trim(), newEmpDeptId);
            setNewEmpName('');
        }
    };

    return (
        <ModalBase isOpen={isOpen} onClose={onClose} title="표시 및 시스템 설정">
            <div className="flex gap-2 mb-6 border-b border-gray-200 dark:border-gray-700 pb-1">
                <button onClick={() => setActiveTab('general')} className={`pb-2 px-4 text-xs font-bold uppercase tracking-widest transition-colors ${activeTab === 'general' ? 'text-indigo-600 dark:text-indigo-400 border-b-2 border-indigo-600 dark:border-indigo-500' : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-300'}`}>일반 및 연결</button>
                <button onClick={() => setActiveTab('data')} className={`pb-2 px-4 text-xs font-bold uppercase tracking-widest transition-colors ${activeTab === 'data' ? 'text-emerald-600 dark:text-emerald-400 border-b-2 border-emerald-600 dark:border-emerald-500' : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-300'}`}>조직 관리</button>
            </div>

            <div className="space-y-8 pb-32">
                {activeTab === 'general' ? (
                    <>
                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-sky-500 dark:text-sky-400 uppercase tracking-widest border-b border-sky-500/20 dark:border-sky-400/20 pb-2">파비콘 (브라우저 탭 아이콘)</h4>
                        <div className="flex items-center gap-4">
                            <div className="w-16 h-16 shrink-0 rounded-xl bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 flex items-center justify-center overflow-hidden">
                                {favicon
                                    ? <img src={favicon} alt="파비콘 미리보기" className="w-10 h-10 object-contain" />
                                    : <span className="text-[10px] font-bold text-gray-400 text-center leading-tight">기본<br/>아이콘</span>}
                            </div>
                            <div className="flex-grow space-y-2">
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => faviconInputRef.current?.click()} disabled={faviconBusy} className="px-4 py-2 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition-all">{faviconBusy ? '처리 중...' : '이미지 올리기'}</button>
                                    {favicon && <button type="button" onClick={handleFaviconReset} disabled={faviconBusy} className="px-4 py-2 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50 text-gray-600 dark:text-gray-300 text-xs font-bold rounded-lg transition-all">기본값으로</button>}
                                </div>
                                <p className="text-[11px] text-gray-500 leading-relaxed">PNG·JPG·SVG 지원 (2MB 이하). 정사각형 이미지를 권장하며, 64×64로 자동 변환되어 모든 사용자에게 적용됩니다.</p>
                            </div>
                            <input ref={faviconInputRef} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleFaviconFile(f); e.target.value = ''; }} />
                        </div>

                        <div className="flex items-center gap-4 pt-4 border-t border-gray-200 dark:border-gray-700">
                            <div className="w-24 h-16 shrink-0 rounded-xl bg-white dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 flex items-center justify-center overflow-hidden p-1.5">
                                {printLogo
                                    ? <img src={printLogo} alt="인쇄 로고 미리보기" className="max-w-full max-h-full object-contain" />
                                    : <span className="text-[10px] font-bold text-gray-400 text-center leading-tight">인쇄 로고<br />없음</span>}
                            </div>
                            <div className="flex-grow space-y-2">
                                <p className="text-xs font-bold text-gray-700 dark:text-gray-200">인쇄용 로고 <span className="font-medium text-gray-400">(일정표 머리글)</span></p>
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => logoInputRef.current?.click()} disabled={logoBusy} className="px-4 py-2 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition-all">{logoBusy ? '처리 중...' : '로고 올리기'}</button>
                                    {printLogo && <button type="button" onClick={handleLogoReset} disabled={logoBusy} className="px-4 py-2 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50 text-gray-600 dark:text-gray-300 text-xs font-bold rounded-lg transition-all">삭제</button>}
                                </div>
                                <p className="text-[11px] text-gray-500 leading-relaxed">인쇄 시 선명하도록 가로로 긴 원본(권장 600px 이상)을 올리세요. 비율 그대로 최대 900×360으로 저장되며, 없으면 파비콘을 대신 사용합니다.</p>
                            </div>
                            <input ref={logoInputRef} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleLogoFile(f); e.target.value = ''; }} />
                        </div>
                    </section>

                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-rose-500 dark:text-rose-400 uppercase tracking-widest border-b border-rose-500/20 dark:border-rose-400/20 pb-2">보안 설정</h4>
                        <div className="space-y-3">
                            {hasAdminPassword() ? (
                                <div className="px-3 py-2 bg-indigo-500/10 border border-indigo-500/20 rounded-lg text-indigo-600 dark:text-indigo-400 text-xs font-bold flex items-center gap-2"><span>🛡️</span>관리자 비밀번호가 환경 변수(.env)로 관리됩니다.</div>
                            ) : (
                                <p className="text-xs text-rose-600 dark:text-rose-200 leading-relaxed">비밀번호가 설정되지 않았습니다. 서버 .env의 VITE_ADMIN_PASSWORD로 설정한 뒤 다시 빌드하세요.</p>
                            )}
                        </div>
                    </section>

                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-indigo-500 dark:text-indigo-400 uppercase tracking-widest border-b border-indigo-500/20 dark:border-indigo-400/20 pb-2">MySQL API 서버 연결</h4>
                        <div className="space-y-3">
                            <div className="p-4 bg-gray-100 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700 space-y-3">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 rounded-full bg-emerald-500/20 text-emerald-600 dark:text-emerald-400">
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5"><path fillRule="evenodd" d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12zm13.36-1.814a.75.75 0 10-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 00-1.06 1.06l2.25 2.25a.75.75 0 001.14-.094l3.75-5.25z" clipRule="evenodd" /></svg>
                                    </div>
                                    <div>
                                        <p className="text-sm font-bold text-gray-800 dark:text-gray-200">환경 변수로 연결됨</p>
                                        <p className="text-xs text-gray-500">시스템 환경 변수(.env) 설정을 사용 중입니다.</p>
                                    </div>
                                </div>
                                <button onClick={copySql} className="w-full py-2.5 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 text-xs font-bold rounded-lg transition-all border border-gray-300 dark:border-gray-600">MySQL 초기 설정 스크립트 복사</button>
                            </div>
                        </div>
                    </section>

                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-emerald-500 dark:text-emerald-400 uppercase tracking-widest border-b border-emerald-500/20 dark:border-emerald-400/20 pb-2">테이블 레이아웃</h4>
                        <SliderField label="날짜 칸 너비 (가로)" value={settings.dayWidth} min={30} max={120} onChange={(v) => update('dayWidth', v)} colorClass="text-emerald-600 dark:text-emerald-300" />
                        <SliderField label="행 높이 (세로)" value={settings.rowHeight} min={35} max={120} onChange={(v) => update('rowHeight', v)} colorClass="text-emerald-600 dark:text-emerald-300" />
                    </section>

                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-amber-500 dark:text-amber-400 uppercase tracking-widest border-b border-amber-500/20 dark:border-amber-400/20 pb-2">바 스타일 및 폰트</h4>
                        <SliderField label="프로젝트 바 높이" value={settings.projectBarHeight} min={10} max={60} onChange={(v) => update('projectBarHeight', v)} colorClass="text-amber-600 dark:text-amber-300" />
                        <SliderField label="태스크 바 높이" value={settings.taskBarHeight} min={10} max={60} onChange={(v) => update('taskBarHeight', v)} colorClass="text-amber-600 dark:text-amber-300" />
                        <SliderField label="내용 글자 크기" value={settings.fontSize} min={8} max={26} onChange={(v) => update('fontSize', v)} colorClass="text-amber-600 dark:text-amber-300" />
                        <SliderField label="제목줄 글자 크기" value={settings.headerFontSize} min={8} max={22} onChange={(v) => update('headerFontSize', v)} colorClass="text-amber-600 dark:text-amber-300" />
                    </section>
                    
                    <button onClick={onClose} className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 text-white font-black text-sm uppercase tracking-widest rounded-xl transition-all shadow-xl shadow-indigo-500/20 active:scale-95">닫기</button>
                    </>
                ) : (
                    <>
                    {/* Data Management Tab */}
                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-emerald-500 dark:text-emerald-400 uppercase tracking-widest border-b border-emerald-500/20 dark:border-emerald-400/20 pb-2">부서 관리</h4>
                        <form onSubmit={handleAddDept} className="flex gap-2">
                            <input type="text" value={newDeptName} onChange={e => setNewDeptName(e.target.value)} placeholder="새 부서 이름" className="flex-grow bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-lg p-2 text-gray-900 dark:text-white text-xs focus:ring-1 focus:ring-emerald-500 outline-none" />
                            <button type="submit" className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors"><PlusIcon className="h-4 w-4"/></button>
                        </form>
                        <div className="max-h-40 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                            {departments.map(d => (
                                <div key={d.id} className="flex justify-between items-center bg-gray-100/50 dark:bg-gray-700/30 p-2 rounded-lg border border-gray-200 dark:border-gray-700/50">
                                    <span className="text-sm text-gray-800 dark:text-gray-200 font-bold">{d.name}</span>
                                    <button onClick={() => onDeleteDepartment(d.id)} className="text-gray-500 hover:text-red-400 p-1"><XMarkIcon className="h-4 w-4"/></button>
                                </div>
                            ))}
                        </div>
                    </section>

                    <section className="space-y-5">
                        <h4 className="text-xs font-bold text-blue-500 dark:text-blue-400 uppercase tracking-widest border-b border-blue-500/20 dark:border-blue-400/20 pb-2">직원 관리</h4>
                        <form onSubmit={handleAddEmp} className="flex flex-col gap-2">
                             <div className="flex gap-2">
                                <select value={newEmpDeptId} onChange={e => setNewEmpDeptId(e.target.value)} className="w-1/3 bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-lg p-2 text-gray-900 dark:text-white text-xs focus:ring-1 focus:ring-blue-500 outline-none appearance-none">
                                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                                </select>
                                <input type="text" value={newEmpName} onChange={e => setNewEmpName(e.target.value)} placeholder="새 직원 이름" className="flex-grow bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-lg p-2 text-gray-900 dark:text-white text-xs focus:ring-1 focus:ring-blue-500 outline-none" />
                                <button type="submit" className="px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors"><PlusIcon className="h-4 w-4"/></button>
                            </div>
                        </form>
                        <div className="max-h-60 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                            {employees.map(e => {
                                const deptName = departments.find(d => d.id === e.departmentId)?.name || 'Unknown';
                                return (
                                    <div key={e.id} className="flex justify-between items-center bg-gray-100/50 dark:bg-gray-700/30 p-2 rounded-lg border border-gray-200 dark:border-gray-700/50">
                                        <div className="flex flex-col">
                                            <span className="text-sm text-gray-800 dark:text-gray-200 font-bold">{e.name}</span>
                                            <span className="text-[10px] text-gray-500 uppercase">{deptName}</span>
                                        </div>
                                        <button onClick={() => onDeleteEmployee(e.id)} className="text-gray-500 hover:text-red-400 p-1"><XMarkIcon className="h-4 w-4"/></button>
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                    </>
                )}
            </div>
        </ModalBase>
    );
};

const AuthModal: FC<{ isOpen: boolean; onClose: () => void; onSuccess: () => void }> = ({ isOpen, onClose, onSuccess }) => {
    const [password, setPassword] = useState('');
    const [error, setError] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (isOpen) {
            setPassword('');
            setError(false);
            setTimeout(() => inputRef.current?.focus(), 100);
        }
    }, [isOpen]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (verifyAdminPassword(password)) {
            onSuccess();
            onClose();
        } else {
            setError(true);
            setPassword('');
        }
    };

    return (
        <ModalBase isOpen={isOpen} onClose={onClose} title="관리자 인증">
            <form onSubmit={handleSubmit} className="space-y-6">
                 <div className="p-4 bg-gray-100 dark:bg-gray-700/50 rounded-xl border border-gray-200 dark:border-gray-600">
                    <p className="text-sm text-gray-600 dark:text-gray-300 text-center">설정 메뉴에 접근하려면 비밀번호를 입력하세요.</p>
                </div>
                <div>
                    <input 
                        ref={inputRef}
                        type="password" 
                        value={password} 
                        onChange={e => { setPassword(e.target.value); setError(false); }} 
                        placeholder="비밀번호 입력" 
                        className={`w-full bg-gray-50 dark:bg-gray-900/50 border ${error ? 'border-red-500 focus:ring-red-500' : 'border-gray-300 dark:border-gray-600 focus:ring-indigo-500'} rounded-xl p-4 text-gray-900 dark:text-white text-lg text-center tracking-widest focus:ring-2 outline-none transition-all`} 
                        autoFocus
                    />
                    {error && <p className="text-red-500 dark:text-red-400 text-xs font-bold text-center mt-2 animate-pulse">비밀번호가 일치하지 않습니다.</p>}
                </div>
                <button type="submit" className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 text-white font-black rounded-xl transition-all shadow-lg shadow-indigo-500/20 active:scale-95">확인</button>
            </form>
        </ModalBase>
    );
};

// --- Task/Project Management Modals ---

const AVAILABLE_COLORS = [
    'bg-blue-500', 'bg-indigo-500', 'bg-violet-500',
    'bg-purple-500', 'bg-fuchsia-500', 'bg-pink-500',
    'bg-rose-500', 'bg-red-500', 'bg-orange-500',
    'bg-amber-500', 'bg-green-500', 'bg-emerald-500',
    'bg-teal-500', 'bg-cyan-500', 'bg-sky-500', 'bg-gray-500'
];

// Tailwind 클래스명 → 실제 색상값 (동적 클래스는 빌드에 포함되지 않으므로 인라인 스타일용)
const COLOR_HEX: Record<string, string> = {
    'bg-rose-500': '#f43f5e', 'bg-amber-500': '#f59e0b', 'bg-orange-500': '#f97316',
    'bg-blue-500': '#3b82f6', 'bg-indigo-500': '#6366f1', 'bg-emerald-500': '#10b981',
    'bg-red-500': '#ef4444', 'bg-green-500': '#22c55e', 'bg-purple-500': '#a855f7',
    'bg-gray-500': '#6b7280', 'bg-violet-500': '#8b5cf6', 'bg-fuchsia-500': '#d946ef',
    'bg-pink-500': '#ec4899', 'bg-teal-500': '#14b8a6', 'bg-cyan-500': '#06b6d4',
    'bg-sky-500': '#0ea5e9'
};
const colorToHex = (c?: string | null) => COLOR_HEX[c || ''] || '#6366f1';

// 하나의 달력에서 시작일~종료일 범위를 선택하는 컴포넌트
const RangeCalendar: FC<{ startDate: string; endDate: string; onChange: (start: string, end: string) => void; onComplete?: () => void; single?: boolean }> = ({ startDate, endDate, onChange, onComplete, single }) => {
    const [viewDate, setViewDate] = useState(() => {
        const d = startDate ? new Date(startDate) : new Date();
        return new Date(d.getFullYear(), d.getMonth(), 1);
    });
    const [selecting, setSelecting] = useState(false); // true = 종료일 선택 대기 중
    const [hoverDate, setHoverDate] = useState<string | null>(null);

    // 시작일이 바뀌면 해당 월로 이동 (모달 재사용 시 이전 태스크 월이 남는 것 방지)
    useEffect(() => {
        if (startDate) {
            const d = new Date(startDate);
            setViewDate(new Date(d.getFullYear(), d.getMonth(), 1));
        }
    }, [startDate]);

    const todayStr = formatDate(new Date());
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const firstDayOffset = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells: (string | null)[] = [];
    for (let i = 0; i < firstDayOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(formatDate(new Date(year, month, d)));

    const handleDayClick = (dstr: string) => {
        if (single) {
            // 단일 날짜 선택 모드: 한 번 클릭으로 완료
            onChange(dstr, dstr);
            if (onComplete) onComplete();
            return;
        }
        if (!selecting || dstr < startDate) {
            // 새 범위 시작 (종료일 선택 중에 시작일보다 앞을 클릭해도 새로 시작)
            onChange(dstr, dstr);
            setSelecting(true);
        } else {
            onChange(startDate, dstr);
            setSelecting(false);
            setHoverDate(null);
            if (onComplete) onComplete();
        }
    };

    // 종료일 선택 중에는 호버 위치까지를 미리보기 범위로 표시
    const rangeEnd = selecting ? (hoverDate && hoverDate > startDate ? hoverDate : startDate) : endDate;
    const isInRange = (dstr: string) => !!startDate && dstr >= startDate && dstr <= rangeEnd;
    const isEndpoint = (dstr: string) => dstr === startDate || dstr === rangeEnd;

    const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

    return (
        <div className="bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 select-none">
            <div className="flex items-center justify-between mb-2">
                <button type="button" onClick={() => setViewDate(new Date(year, month - 1, 1))} className="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 transition-colors"><ChevronLeftIcon className="h-4 w-4" /></button>
                <span className="text-sm font-black text-gray-800 dark:text-gray-100">{year}년 {month + 1}월</span>
                <button type="button" onClick={() => setViewDate(new Date(year, month + 1, 1))} className="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 transition-colors"><ChevronRightIcon className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-7 mb-1">
                {WEEKDAYS.map((w, i) => (
                    <div key={w} className={`h-6 flex items-center justify-center text-[10px] font-bold ${i === 0 ? 'text-rose-500' : i === 6 ? 'text-blue-500' : 'text-gray-500'}`}>{w}</div>
                ))}
            </div>
            <div className="grid grid-cols-7 gap-y-0.5" onMouseLeave={() => setHoverDate(null)}>
                {cells.map((dstr, i) => {
                    if (!dstr) return <div key={`empty-${i}`} />;
                    const endpoint = isEndpoint(dstr);
                    const inRange = isInRange(dstr);
                    const isToday = dstr === todayStr;
                    return (
                        <button
                            type="button"
                            key={dstr}
                            onClick={() => handleDayClick(dstr)}
                            onMouseEnter={() => selecting && setHoverDate(dstr)}
                            className={`h-8 flex items-center justify-center text-xs transition-colors cursor-pointer
                                ${endpoint ? 'bg-indigo-600 text-white font-black rounded-lg shadow-md shadow-indigo-500/30'
                                    : inRange ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-bold'
                                    : 'text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg'}
                                ${isToday && !endpoint ? 'ring-1 ring-inset ring-indigo-400 rounded-lg font-black' : ''}`}
                        >
                            {parseInt(dstr.slice(8))}
                        </button>
                    );
                })}
            </div>
            <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-600 text-center text-[11px] font-bold text-gray-600 dark:text-gray-300">
                {single
                    ? <span>이동할 날짜를 선택하세요</span>
                    : selecting
                        ? <span className="text-indigo-500 dark:text-indigo-400 animate-pulse">종료일을 선택하세요 ({startDate} ~ )</span>
                        : startDate && endDate
                            ? <span>{startDate} ~ {endDate} · <span className="text-indigo-600 dark:text-indigo-400">{getDaysBetween(new Date(startDate), new Date(endDate))}일</span></span>
                            : <span>시작일을 선택하세요</span>}
            </div>
        </div>
    );
};

type TaskSegment = { start: string; end: string; note?: string };

const TaskModal: FC<{
    isOpen: boolean;
    onClose: () => void;
    onSubmit: (data: { name: string; employeeId: string; segments: TaskSegment[]; description: string; color: string; priority: number }) => Promise<void>;
    employees: Employee[];
    departments: Department[];
    task?: Task;
    project: Project | null;
}> = ({ isOpen, onClose, onSubmit, employees, departments, task, project }) => {
    const [name, setName] = useState('');
    const [employeeId, setEmployeeId] = useState('');
    const [selectedDeptId, setSelectedDeptId] = useState('');
    const [segments, setSegments] = useState<TaskSegment[]>([]);
    const [description, setDescription] = useState('');
    const [color, setColor] = useState('bg-blue-500'); // 기본값 파랑
    const [priority, setPriority] = useState(2); // 중요도: 3=상, 2=중, 1=하
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [openCalIndex, setOpenCalIndex] = useState<number | null>(null); // 어느 일정의 달력이 열려있는지

    const prevIsOpenRef = useRef(false);

    useEffect(() => {
        if (isOpen && !prevIsOpenRef.current) {
            setOpenCalIndex(null);
            if (task) {
                setName(task.name);
                setEmployeeId(task.employeeId);
                const assignedEmp = employees.find(e => e.id === task.employeeId);
                if (assignedEmp) setSelectedDeptId(assignedEmp.departmentId);
                else if (departments.length > 0) setSelectedDeptId(departments[0].id);

                // 저장된 일정 목록이 있으면 사용, 없으면 시작~종료일을 단일 일정으로
                const saved = Array.isArray(task.segments) && task.segments.length > 0
                    ? task.segments.map(s => ({ start: s.start, end: s.end, note: s.note || '' }))
                    : [{ start: formatDate(new Date(task.startDate)), end: formatDate(new Date(task.endDate)) }];
                setSegments(saved);
                setDescription(task.description || '');
                setColor(task.color || 'bg-blue-500'); // 기존 색상 불러오기
                setPriority(task.priority || 2);
            } else {
                setName('');
                const defaultDept = departments[0];
                setSelectedDeptId(defaultDept ? defaultDept.id : '');
                const defaultEmp = employees.find(e => e.departmentId === (defaultDept ? defaultDept.id : '')) || employees[0];
                setEmployeeId(defaultEmp ? defaultEmp.id : '');
                setSegments([{ start: formatDate(new Date()), end: formatDate(addDays(new Date(), 2)) }]);
                setDescription('');
                setColor('bg-blue-500'); // 새 태스크 기본값
                setPriority(2);
            }
        }
        prevIsOpenRef.current = isOpen;
    }, [isOpen, task, employees, departments]);

    const handleDeptChange = (newDeptId: string) => {
        setSelectedDeptId(newDeptId);
        const empsInDept = employees.filter(e => e.departmentId === newDeptId);
        if (empsInDept.length > 0) setEmployeeId(empsInDept[0].id);
        else setEmployeeId('');
    };

    // 일정 목록 편집
    const updateSegment = (index: number, start: string, end: string) => {
        setSegments(prev => prev.map((s, i) => i === index ? { ...s, start, end } : s));
    };
    const updateSegmentNote = (index: number, note: string) => {
        setSegments(prev => prev.map((s, i) => i === index ? { ...s, note } : s));
    };
    const addSegment = () => {
        setSegments(prev => {
            const lastEnd = prev.length > 0 ? prev[prev.length - 1].end : formatDate(new Date());
            const start = formatDate(addDays(new Date(lastEnd), 2));
            const next = [...prev, { start, end: formatDate(addDays(new Date(lastEnd), 4)) }];
            setOpenCalIndex(next.length - 1); // 새 일정의 달력을 바로 열어줌
            return next;
        });
    };
    const removeSegment = (index: number) => {
        setSegments(prev => prev.length > 1 ? prev.filter((_, i) => i !== index) : prev);
        setOpenCalIndex(null);
    };
    // 일정이 1개일 때만 쓰는 기간(일) 입력
    const handleDurationChange = (value: number) => {
        const d = Math.max(1, isNaN(value) ? 1 : value);
        setSegments(prev => prev.length === 1
            ? [{ start: prev[0].start, end: formatDate(addDays(new Date(prev[0].start), d - 1)) }]
            : prev);
    };

    const handleFormSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!employeeId) { alert('담당자를 선택해주세요.'); return; }
        if (segments.length === 0) { alert('일정을 선택해주세요.'); return; }
        setIsSubmitting(true);
        try {
            const sorted = [...segments].sort((a, b) => a.start.localeCompare(b.start));
            await onSubmit({ name, employeeId, segments: sorted, description, color, priority });
        } finally { setIsSubmitting(false); }
    };

    const filteredEmployees = useMemo(() => {
        if (!selectedDeptId) return employees;
        return employees.filter(e => e.departmentId === selectedDeptId);
    }, [employees, selectedDeptId]);

    const getColorStyle = colorToHex;

    return (
        <ModalBase isOpen={isOpen} onClose={onClose} title={task ? '태스크 수정' : '새 태스크 추가'}>
            <form onSubmit={handleFormSubmit} className="space-y-4">
                {project && <div className="text-[10px] text-indigo-500 dark:text-indigo-400 font-black uppercase tracking-widest mb-1 px-1">PROJECT: {project.name}</div>}
                
                {/* 1. 이름 입력 */}
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">태스크 이름</label>
                    <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="작업 내용을 입력하세요" className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none transition-all" required />
                </div>
                
                {/* 2. 색상 선택 (추가된 부분) */}
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">색상 선택</label>
                    <div className="flex flex-wrap gap-2 p-2 bg-gray-100 dark:bg-gray-700/50 rounded-xl">
                        {AVAILABLE_COLORS.map((c) => (
                            <button
                                type="button"
                                key={c}
                                onClick={() => setColor(c)}
                                className={`w-6 h-6 rounded-full transition-transform hover:scale-110 focus:outline-none ring-2 ${color === c ? 'ring-gray-900 dark:ring-white scale-110' : 'ring-transparent'}`}
                                style={{ backgroundColor: getColorStyle(c) }}
                            />
                        ))}
                    </div>
                </div>

                {/* 3. 부서 및 담당자 */}
                <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                        <label className="text-xs text-gray-500 font-bold ml-1">부서 선택</label>
                        <select value={selectedDeptId} onChange={e => handleDeptChange(e.target.value)} className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none transition-all appearance-none cursor-pointer">
                            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                        </select>
                    </div>
                    <div className="space-y-1">
                        <label className="text-xs text-gray-500 font-bold ml-1">담당자</label>
                        <select value={employeeId} onChange={e => setEmployeeId(e.target.value)} disabled={filteredEmployees.length === 0} className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none transition-all appearance-none cursor-pointer disabled:opacity-50">
                             {filteredEmployees.length === 0 ? <option>직원 없음</option> : filteredEmployees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                        </select>
                    </div>
                </div>

                {/* 중요도 (평가 가중치: 상=3, 중=2, 하=1) */}
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">중요도 <span className="text-gray-400 font-medium">(평가 가중치에 반영)</span></label>
                    <div className="grid grid-cols-3 gap-2">
                        {([[3, '상', 'bg-rose-600', 'text-rose-500 border-rose-500/40'], [2, '중', 'bg-amber-500', 'text-amber-500 border-amber-500/40'], [1, '하', 'bg-gray-500', 'text-gray-400 border-gray-400/40']] as const).map(([val, label, activeBg, inactive]) => (
                            <button key={val} type="button" onClick={() => setPriority(val)} className={`py-2.5 rounded-xl text-sm font-black transition-all border ${priority === val ? `${activeBg} text-white border-transparent shadow-lg` : `bg-gray-100 dark:bg-gray-700/50 ${inactive}`}`}>{label}</button>
                        ))}
                    </div>
                </div>

                {/* 4. 일정 목록 — 여러 일정 추가 가능, 각 일정은 달력 클릭으로 범위 선택 */}
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">일정 {segments.length > 1 && <span className="text-indigo-500">({segments.length}개)</span>}</label>
                    <div className="space-y-2">
                        {segments.map((seg, i) => (
                            <div key={i}>
                                <div className="flex items-center gap-2">
                                    <button type="button" onClick={() => setOpenCalIndex(openCalIndex === i ? null : i)} className="flex-grow flex items-center gap-3 bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-left focus:ring-2 focus:ring-indigo-500 outline-none transition-all hover:border-indigo-400 dark:hover:border-indigo-500">
                                        <CalendarIcon className={`h-5 w-5 flex-shrink-0 ${openCalIndex === i ? 'text-indigo-500' : 'text-gray-400'}`} />
                                        <span className="text-gray-900 dark:text-white text-sm font-bold">{seg.start} ~ {seg.end}</span>
                                        <span className="ml-auto text-xs font-black text-indigo-600 dark:text-indigo-400">{getDaysBetween(new Date(seg.start), new Date(seg.end))}일</span>
                                        <ChevronDownIcon className={`h-4 w-4 text-gray-400 transition-transform ${openCalIndex === i ? 'rotate-180' : ''}`} />
                                    </button>
                                    {segments.length > 1 && (
                                        <button type="button" onClick={() => removeSegment(i)} title="일정 삭제" className="p-2 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-500/10 transition-colors shrink-0"><XMarkIcon className="h-4 w-4" /></button>
                                    )}
                                </div>
                                {openCalIndex === i && (
                                    <div className="mt-1">
                                        <RangeCalendar startDate={seg.start} endDate={seg.end} onChange={(s, e) => updateSegment(i, s, e)} onComplete={() => setOpenCalIndex(null)} />
                                    </div>
                                )}
                                <input type="text" value={seg.note || ''} onChange={e => updateSegmentNote(i, e.target.value)} placeholder="이 일정의 내용 (선택)" className="mt-1 w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 text-xs text-gray-900 dark:text-white focus:ring-1 focus:ring-indigo-500 outline-none transition-all placeholder-gray-400 dark:placeholder-gray-500" />
                            </div>
                        ))}
                        <button type="button" onClick={addSegment} className="w-full flex items-center justify-center gap-1.5 py-2 border border-dashed border-gray-300 dark:border-gray-600 rounded-xl text-xs font-bold text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-400 dark:hover:border-indigo-500 transition-colors">
                            <PlusIcon className="h-4 w-4" /> 일정 추가
                        </button>
                    </div>
                </div>
                {segments.length === 1 && (
                    <div className="space-y-1">
                         <label className="text-xs text-gray-500 font-bold ml-1">기간 (일) — 직접 입력하면 종료일이 자동 계산됩니다</label>
                         <input type="number" min="1" value={getDaysBetween(new Date(segments[0].start), new Date(segments[0].end))} onChange={e => handleDurationChange(parseInt(e.target.value))} className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none transition-all" />
                    </div>
                )}
                
                {/* 5. 설명 */}
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">상세 설명</label>
                    <textarea value={description} onChange={e => setDescription(e.target.value)} rows={4} className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-3 text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none resize-none transition-all" placeholder="구체적인 내용을 입력하세요" />
                </div>
                <button type="submit" disabled={isSubmitting} className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white font-black rounded-xl transition-all shadow-lg shadow-indigo-500/20 mt-4 active:scale-95">
                    {isSubmitting ? '저장 중...' : '저장 완료'}
                </button>
            </form>
        </ModalBase>
    );
};

const ProjectModal: FC<{
    isOpen: boolean;
    onClose: () => void;
    onSubmit: (name: string, color: string) => Promise<void>;
    project: Project | null;
}> = ({ isOpen, onClose, onSubmit, project }) => {
    const [name, setName] = useState('');
    const [color, setColor] = useState('bg-indigo-500');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const prevIsOpenRef = useRef(false);

    useEffect(() => {
        if (isOpen && !prevIsOpenRef.current) {
            setName(project?.name || '');
            setColor(project?.color || 'bg-indigo-500');
        }
        prevIsOpenRef.current = isOpen;
    }, [isOpen, project]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSubmitting(true);
        try {
            await onSubmit(name, color);
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <ModalBase isOpen={isOpen} onClose={onClose} title={project ? '프로젝트 수정' : '새 프로젝트 추가'}>
            <form onSubmit={handleSubmit} className="space-y-6">
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">프로젝트 명칭</label>
                    <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="프로젝트 이름을 입력하세요" className="w-full bg-gray-100 dark:bg-gray-700/50 border border-gray-300 dark:border-gray-600 rounded-xl p-4 text-lg font-bold text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none transition-all" required autoFocus />
                </div>
                <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-bold ml-1">색상 선택</label>
                    <div className="flex flex-wrap gap-2 p-2 bg-gray-100 dark:bg-gray-700/50 rounded-xl">
                        {AVAILABLE_COLORS.map((c) => (
                            <button
                                type="button"
                                key={c}
                                onClick={() => setColor(c)}
                                className={`w-6 h-6 rounded-full transition-transform hover:scale-110 focus:outline-none ring-2 ${color === c ? 'ring-gray-900 dark:ring-white scale-110' : 'ring-transparent'}`}
                                style={{ backgroundColor: colorToHex(c) }}
                            />
                        ))}
                    </div>
                </div>
                <button type="submit" disabled={isSubmitting} className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white font-black rounded-xl transition-all shadow-lg shadow-indigo-500/20 active:scale-95">
                    {isSubmitting ? '처리 중...' : project ? '저장 완료' : '프로젝트 생성'}
                </button>
            </form>
        </ModalBase>
    );
};

const ConfirmationModal: FC<{
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => Promise<void>;
    title: string;
    message: string;
}> = ({ isOpen, onClose, onConfirm, title, message }) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    
    const handleConfirm = async () => {
        setIsSubmitting(true);
        try {
            await onConfirm();
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <ModalBase isOpen={isOpen} onClose={onClose} title={title}>
            <div className="space-y-8">
                <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-2xl">
                    <p className="text-gray-700 dark:text-gray-200 leading-relaxed text-sm text-center">{message}</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                    <button onClick={onClose} disabled={isSubmitting} className="py-4 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-white font-bold rounded-xl transition-all active:scale-95 disabled:opacity-50">취소</button>
                    <button onClick={handleConfirm} disabled={isSubmitting} className="py-4 bg-red-600 hover:bg-red-500 text-white font-black rounded-xl transition-all shadow-lg shadow-red-500/20 active:scale-95 disabled:opacity-50">
                        {isSubmitting ? '삭제 중...' : '삭제 확인'}
                    </button>
                </div>
            </div>
        </ModalBase>
    );
};

// --- 프로젝트 일정표 인쇄 (A4 가로) ---

const PRINT_CSS = `
#print-sheet { --pad-t:8mm; --pad-r:8mm; --pad-b:8mm; --pad-l:20mm;   /* 왼쪽은 바인딩(구멍 뚫는) 여백 */
    width: 297mm; min-height: 210mm; padding: var(--pad-t) var(--pad-r) var(--pad-b) var(--pad-l);
    position: relative; background:#fff; color:#111827; box-sizing:border-box;
    font-family:'Pretendard', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact;
    /* 미리보기에서 210mm 마다 쪽 경계선을 보여 준다(인쇄물에는 안 나옴) */
    background-image: repeating-linear-gradient(to bottom, transparent 0, transparent calc(210mm - 1px), #cbd5e1 calc(210mm - 1px), #cbd5e1 210mm); }
#print-sheet table.ps-form { width:100%; border-collapse:collapse; table-layout:fixed; margin-bottom:3mm; }
#print-sheet table.ps-form td, #print-sheet table.ps-form th { border:0.5pt solid #334155; padding:1mm;
    font-size:8pt; text-align:center; vertical-align:middle; word-break:keep-all; }
#print-sheet .pf-logo { padding:2mm 1.5mm !important; }
#print-sheet .pf-logo-img { height:14mm; max-width:30mm; object-fit:contain; display:block; margin:0 auto; }
#print-sheet .pf-corp-kr { font-size:13pt; font-weight:800; letter-spacing:-0.2pt; color:#1e3a8a; line-height:1.2; }
#print-sheet .pf-head-cell { padding:2.5mm 3mm !important; }
#print-sheet .pf-title { font-size:19pt; font-weight:800; letter-spacing:0.35em; text-indent:0.35em; line-height:1.2; }
#print-sheet .pf-title-rule { width:28mm; height:0; border-top:0.6pt solid #94a3b8; margin:1.6mm auto; }
#print-sheet .pf-h { background:#eef2f7; font-weight:800; color:#1e293b; }
#print-sheet .pf-appr { background:#eef2f7; font-weight:800; line-height:1.15; padding:1mm 0 !important; }
#print-sheet .pf-grade { font-size:14pt; font-weight:800; }
#print-sheet .pf-sign { height:13mm; vertical-align:bottom !important; padding:0 1.5mm 1mm 1.5mm !important; }
#print-sheet .pf-slash { display:block; border-top:0.3pt dotted #94a3b8; padding-top:0.6mm; font-size:7pt; color:#94a3b8; }
#print-sheet .pf-pname { font-size:12pt; font-weight:800; letter-spacing:-0.2pt; line-height:1.3; }
#print-sheet .pf-pdesc { font-size:7pt; color:#475569; font-weight:700; margin-top:1mm; }
#print-sheet .pf-v { font-weight:700; }
#print-sheet table.ps-table { width:100%; border-collapse:collapse; table-layout:fixed; }
#print-sheet table.ps-table th, #print-sheet table.ps-table td { border:0.4pt solid #94a3b8; padding:1mm 1.2mm;
    font-size:7.5pt; line-height:1.35; vertical-align:middle; word-break:break-word; }
#print-sheet table.ps-table thead { display:table-header-group; }
#print-sheet table.ps-table thead th { background:#e8edf7; font-weight:800; text-align:center; color:#1e293b; font-size:7pt; }
#print-sheet table.ps-table tbody tr { break-inside:avoid; page-break-inside:avoid; }
#print-sheet table.ps-table tbody tr:nth-child(even) td { background:#fafbfd; }
#print-sheet .ps-c { text-align:center; }
#print-sheet table.ps-table thead th.ps-colh { padding:0.6mm 0; white-space:nowrap; overflow:hidden; }
#print-sheet .ps-date { text-align:center; white-space:nowrap; font-variant-numeric:tabular-nums; }
#print-sheet .ps-name { font-weight:700; }
#print-sheet .ps-gantt { padding:0 !important; }
#print-sheet .ps-gantt-inner { position:relative; height:6mm; }
#print-sheet .ps-grid { position:absolute; inset:0; display:flex; }
#print-sheet .ps-grid > span { border-right:0.3pt solid #e2e8f0; display:block; height:100%; }
#print-sheet .ps-link { position:absolute; top:3mm; height:0; border-top:0.6pt dashed; }
#print-sheet .ps-bar { position:absolute; top:1.3mm; height:3.4mm; border-radius:0.8mm; overflow:hidden; background:#fff; }
#print-sheet .ps-bar-fill { height:100%; }
#print-sheet .ps-desc { font-size:7pt; color:#334155; }
#print-sheet .ps-note { color:#475569; }
#print-sheet .ps-empty { padding:10mm; text-align:center; color:#64748b; font-weight:700; }
#print-sheet .ps-foot { display:flex; justify-content:space-between; font-size:7pt; color:#64748b; font-weight:700; }
#print-sheet tfoot { display:table-footer-group; }   /* 여러 장이면 쪽마다 아래에 반복된다 */
#print-sheet td.ps-foot-cell { border:0 !important; border-top:0.4pt solid #94a3b8 !important;
    padding:1.2mm 0.5mm 0 0.5mm !important; }
#print-sheet .ps-foot-standalone { position:absolute; left:var(--pad-l); right:var(--pad-r); bottom:8mm;
    border-top:0.3pt solid #cbd5e1; padding-top:1.5mm; }

@media print {
    @page { size: A4 landscape; margin: 8mm 8mm 8mm 20mm; }   /* 왼쪽 = 바인딩 여백 */
    html, body { position:static !important; overflow:visible !important; height:auto !important;
        width:auto !important; background:#fff !important; }
    #root { display:none !important; }
    .print-overlay { position:static !important; display:block !important; padding:0 !important; margin:0 !important;
        background:none !important; backdrop-filter:none !important; overflow:visible !important; }
    .print-shell { position:static !important; max-width:none !important; width:auto !important; margin:0 !important;
        box-shadow:none !important; border:0 !important; border-radius:0 !important; background:#fff !important; }
    .print-body { max-height:none !important; overflow:visible !important; padding:0 !important; background:#fff !important; }
    #print-sheet { --pad-t:0mm; --pad-r:0mm; --pad-b:0mm; --pad-l:0mm;
        width:100% !important; min-height:193mm !important; padding:0 !important;
        box-shadow:none !important; background-image:none !important; }
    .no-print { display:none !important; }
}`;

const PrintPreviewModal: FC<{
    project: Project | null;
    onClose: () => void;
    employeeMap: Map<string, Employee>;
    departmentMap: Map<string, Department>;
}> = ({ project, onClose, employeeMap, departmentMap }) => {
    // 인쇄용 로고를 우선 사용하고, 없으면 파비콘으로 대체
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => {
        if (!project) return;
        getPrintLogo().then(r => setLogo(r.dataUrl)).catch(e => console.error('로고 로드 실패', e));
    }, [project]);

    // 표가 한 쪽에 들어가면 본문 행 높이를 늘려 지면을 채운다 (하단 글자 줄은 그대로 둔다)
    const sheetRef = useRef<HTMLDivElement>(null);
    const [rowH, setRowH] = useState<number | null>(null);
    useEffect(() => {
        const sheet = sheetRef.current;
        if (!project || !sheet) { setRowH(null); return; }
        const form = sheet.querySelector('table.ps-form') as HTMLElement | null;
        const table = sheet.querySelector('table.ps-table') as HTMLElement | null;
        const rows = table ? Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[] : [];
        if (!form || !table || rows.length === 0) { setRowH(null); return; }
        const prev = rows.map(r => r.style.height);
        rows.forEach(r => { r.style.height = 'auto'; });        // 원래 높이를 잰다
        const headH = (table.querySelector('thead') as HTMLElement | null)?.offsetHeight || 0;
        const footH = (table.querySelector('tfoot') as HTMLElement | null)?.offsetHeight || 0;
        const tallest = Math.max(...rows.map(r => r.offsetHeight));   // 설명이 길어 2줄인 행 기준
        rows.forEach((r, i) => { r.style.height = prev[i]; });
        const mm = 96 / 25.4;
        const avail = 193 * mm - form.offsetHeight - 3 * mm;    // 한 쪽 높이 - 머리글 - 머리글 아래 여백
        const perRow = (avail - headH - footH) / rows.length;   // 본문 행에 균등 분배
        setRowH(perRow > tallest + 1 ? Math.floor(perRow) : null);
    }, [project, logo, project?.tasks?.length]);

    if (!project) return null;

    const tasks = project.tasks || [];
    const hex = colorToHex(project.color);
    const today = formatDate(new Date());
    const shortDate = (d: string) => d.slice(2);   // 2026-12-03 -> 26-12-03 (칸 폭에 맞춤)

    // 태스크별 일정 구간 (segments 없으면 시작~종료 1개)
    const segsOf = (t: Task) => (Array.isArray(t.segments) && t.segments.length > 0
        ? [...t.segments].sort((a, b) => a.start.localeCompare(b.start))
        : [{ start: formatDate(new Date(t.startDate)), end: formatDate(new Date(t.endDate)), note: undefined as string | undefined }]);

    const pStart = tasks.length ? new Date(Math.min(...tasks.map(t => new Date(t.startDate).getTime()))) : new Date();
    const pEnd = tasks.length ? new Date(Math.max(...tasks.map(t => new Date(t.endDate).getTime()))) : new Date();
    const spanDays = tasks.length ? getDaysBetween(pStart, pEnd) : 0;
    // 기간에 따라 간트 눈금을 일/주/월로 자동 선택 (칸이 너무 촘촘해지지 않도록)
    const unit: 'day' | 'week' | 'month' = spanDays <= 14 ? 'day' : spanDays <= 140 ? 'week' : 'month';

    const cols: { start: Date; days: number }[] = [];
    if (tasks.length) {
        if (unit === 'day') {
            for (let i = 0; i < spanDays; i++) cols.push({ start: addDays(pStart, i), days: 1 });
        } else if (unit === 'week') {
            let cur = snapToViewMode(pStart, 'week');
            while (cur.getTime() <= pEnd.getTime()) { cols.push({ start: cur, days: 7 }); cur = addDays(cur, 7); }
        } else {
            let cur = new Date(pStart.getFullYear(), pStart.getMonth(), 1);
            while (cur.getTime() <= pEnd.getTime()) {
                cols.push({ start: cur, days: new Date(cur.getFullYear(), cur.getMonth() + 1, 0).getDate() });
                cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
            }
        }
    }
    const chartStart = cols.length ? cols[0].start : pStart;
    const chartDays = cols.reduce((s, c) => s + c.days, 0) || 1;
    const pctAt = (d: Date) => ((getDaysBetween(chartStart, d) - 1) / chartDays) * 100;

    // 상단 묶음 헤더 (일/주 눈금은 월로, 월 눈금은 연도로 묶음)
    const groups: { key: string; label: string; span: number }[] = [];
    cols.forEach(c => {
        const key = unit === 'month' ? String(c.start.getFullYear()) : `${c.start.getFullYear()}-${c.start.getMonth()}`;
        const label = unit === 'month' ? `${c.start.getFullYear()}년` : `${c.start.getMonth() + 1}월`;
        const last = groups[groups.length - 1];
        if (last && last.key === key) last.span++;
        else groups.push({ key, label, span: 1 });
    });
    const colLabel = (c: { start: Date }) => unit === 'month' ? `${c.start.getMonth() + 1}월` : String(c.start.getDate());
    const colFont = cols.length > 20 ? '5pt' : cols.length > 12 ? '5.5pt' : '7pt';

    // 인쇄용 로고 > 파비콘 > 회사명 순으로 표기
    const logoEl = document.getElementById('app-favicon') as HTMLLinkElement | null;
    const faviconSrc = logoEl && logoEl.href.startsWith('data:image/') ? logoEl.href : null;
    const logoSrc = logo || faviconSrc;

    // 담당 태스크가 많은 순으로 책임자·담당자, 참여 부서 집계
    const ownerCount = new Map<string, number>();
    const deptSet: string[] = [];
    tasks.forEach(t => {
        const e = employeeMap.get(t.employeeId);
        if (!e) return;
        ownerCount.set(e.name, (ownerCount.get(e.name) || 0) + 1);
        const dn = departmentMap.get(e.departmentId)?.name;
        if (dn && !deptSet.includes(dn)) deptSet.push(dn);
    });
    const owners = [...ownerCount.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const topOwner = owners[0] || '-';
    const ownerText = owners.length === 0 ? '-' : owners.length === 1 ? owners[0] : `${owners[0]} 외 ${owners.length - 1}명`;
    const deptText = deptSet.join(', ') || '-';

    const doneCount = tasks.filter(t => t.progress === 100).length;
    const avgProgress = tasks.length ? Math.round(tasks.reduce((s, t) => s + (t.progress || 0), 0) / tasks.length) : 0;
    const GANTT_PCT = 29.537, DESC_PCT = 23.132;   // 전체 폭 대비 비율 (여백이 바뀌어도 유지)

    return createPortal(
        <div className="print-overlay fixed inset-0 bg-black/60 backdrop-blur-sm z-[200] flex items-start justify-center p-4 overflow-auto" onClick={onClose}>
            <style>{PRINT_CSS}</style>
            <div className="print-shell bg-gray-200 dark:bg-gray-800 rounded-2xl shadow-2xl my-2 max-w-[96vw]" onClick={e => e.stopPropagation()}>
                <div className="no-print flex items-center justify-between gap-6 px-5 py-3 border-b border-gray-300 dark:border-gray-700">
                    <div>
                        <h3 className="font-black text-gray-900 dark:text-white tracking-tight">인쇄 미리보기</h3>
                        <p className="text-[11px] font-bold text-gray-500">{project.name} · A4 가로 · {unit === 'day' ? '일' : unit === 'week' ? '주' : '월'} 단위 눈금</p>
                    </div>
                    <div className="flex gap-2">
                        <button onClick={() => window.print()} className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black rounded-xl transition-all shadow-lg shadow-indigo-500/20 active:scale-95">인쇄하기</button>
                        <button onClick={onClose} className="px-4 py-2.5 bg-gray-300 dark:bg-gray-700 hover:bg-gray-400 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 text-xs font-black rounded-xl transition-all">닫기</button>
                    </div>
                </div>
                <div className="print-body p-4 overflow-auto" style={{ maxHeight: '78vh' }}>
                    <div id="print-sheet" ref={sheetRef} className="shadow-lg">
                        <table className="ps-form">
                            <colgroup>
                                <col style={{ width: '12.100%' }} /><col style={{ width: '4.982%' }} /><col style={{ width: '35.231%' }} />
                                <col style={{ width: '5.694%' }} /><col style={{ width: '9.253%' }} /><col style={{ width: '2.847%' }} />
                                <col style={{ width: '9.964%' }} /><col style={{ width: '9.964%' }} /><col style={{ width: '9.965%' }} />
                            </colgroup>
                            <tbody>
                                <tr>
                                    <td className="pf-logo" rowSpan={4}>
                                        {logoSrc
                                            ? <img className="pf-logo-img" src={logoSrc} alt="" />
                                            : <div className="pf-corp-kr">다현산업</div>}
                                    </td>
                                    <td className="pf-head-cell" colSpan={2} rowSpan={4}>
                                        <div className="pf-title">일 정 표</div>
                                        <div className="pf-title-rule" />
                                        <div className="pf-pname">{project.name}</div>
                                        <div className="pf-pdesc">
                                            {tasks.length ? `${formatDate(pStart)} ~ ${formatDate(pEnd)} (${spanDays}일)  ·  태스크 ${tasks.length}건  ·  완료 ${doneCount}건` : '등록된 태스크 없음'}
                                        </div>
                                    </td>
                                    <th className="pf-h" colSpan={2}>진행률</th>
                                    <th className="pf-appr" rowSpan={2}>결<br />재</th>
                                    <th className="pf-h">작 성</th>
                                    <th className="pf-h">검 토</th>
                                    <th className="pf-h">승 인</th>
                                </tr>
                                <tr>
                                    <td className="pf-grade" colSpan={2}>{avgProgress}%</td>
                                    <td className="pf-sign"><span className="pf-slash">/</span></td>
                                    <td className="pf-sign"><span className="pf-slash">/</span></td>
                                    <td className="pf-sign"><span className="pf-slash">/</span></td>
                                </tr>
                                <tr>
                                    <th className="pf-h">책임자</th>
                                    <td className="pf-v">{topOwner}</td>
                                    <th className="pf-h" colSpan={2}>작성일자</th>
                                    <td className="pf-v" colSpan={2}>{today}</td>
                                </tr>
                                <tr>
                                    <th className="pf-h">담당자</th>
                                    <td className="pf-v">{ownerText}</td>
                                    <th className="pf-h" colSpan={2}>참여 부서</th>
                                    <td className="pf-v" colSpan={2}>{deptText}</td>
                                </tr>
                            </tbody>
                        </table>

                        {tasks.length === 0 ? (
                            <div className="ps-empty">등록된 태스크가 없습니다.</div>
                        ) : (
                        <table className="ps-table">
                            <colgroup>
                                <col style={{ width: '2.491%' }} /><col style={{ width: '15.658%' }} />
                                <col style={{ width: '5.338%' }} /><col style={{ width: '5.338%' }} />
                                <col style={{ width: '5.694%' }} /><col style={{ width: '5.694%' }} />
                                <col style={{ width: '3.203%' }} /><col style={{ width: '3.915%' }} />
                                {cols.map((_, i) => <col key={i} style={{ width: `${GANTT_PCT / cols.length}%` }} />)}
                                <col style={{ width: `${DESC_PCT}%` }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th rowSpan={2}>No</th>
                                    <th rowSpan={2}>태스크</th>
                                    <th rowSpan={2}>부서</th>
                                    <th rowSpan={2}>담당</th>
                                    <th colSpan={2}>일정</th>
                                    <th rowSpan={2}>일수</th>
                                    <th rowSpan={2}>진행</th>
                                    {groups.map((g, i) => <th key={i} colSpan={g.span}>{g.label}</th>)}
                                    <th rowSpan={2}>상세 내용</th>
                                </tr>
                                <tr>
                                    <th>시작</th>
                                    <th>종료</th>
                                    {cols.map((c, i) => <th key={i} className="ps-colh" style={{ fontSize: colFont }}>{colLabel(c)}</th>)}
                                </tr>
                            </thead>
                            <tfoot>
                                <tr>
                                    <td className="ps-foot-cell" colSpan={9 + cols.length}>
                                        <div className="ps-foot">
                                            <span>다현산업 일정 플래너</span>
                                            <span>출력일 {today}</span>
                                        </div>
                                    </td>
                                </tr>
                            </tfoot>
                            <tbody>
                                {tasks.map((t, idx) => {
                                    const emp = employeeMap.get(t.employeeId);
                                    const dept = emp ? departmentMap.get(emp.departmentId) : undefined;
                                    const segs = segsOf(t);
                                    let before = 0;
                                    const segInfo = segs.map(s => {
                                        const days = getDaysBetween(new Date(s.start), new Date(s.end));
                                        const item = { ...s, days, before };
                                        before += days;
                                        return item;
                                    });
                                    const totalD = before || 1;
                                    const filledDays = (t.progress / 100) * totalD;   // 진행률을 전체 일수로 환산 (화면과 동일)
                                    const tHex = colorToHex(t.color);
                                    const first = segInfo[0], last = segInfo[segInfo.length - 1];
                                    const linkL = pctAt(new Date(first.start));
                                    const linkR = pctAt(addDays(new Date(last.end), 1));
                                    return (
                                        <tr key={t.id} style={rowH ? { height: rowH } : undefined}>
                                            <td className="ps-c">{idx + 1}</td>
                                            <td className="ps-name">{t.name}</td>
                                            <td className="ps-c">{dept?.name || '-'}</td>
                                            <td className="ps-c">{emp?.name || '-'}</td>
                                            <td className="ps-date">{shortDate(first.start)}</td>
                                            <td className="ps-date">{shortDate(last.end)}</td>
                                            <td className="ps-c">{totalD}</td>
                                            <td className="ps-c">{t.progress}%</td>
                                            <td className="ps-gantt" colSpan={cols.length}>
                                                <div className="ps-gantt-inner">
                                                    <div className="ps-grid">
                                                        {cols.map((c, i) => <span key={i} style={{ width: `${(c.days / chartDays) * 100}%` }} />)}
                                                    </div>
                                                    {segInfo.length > 1 && (
                                                        <div className="ps-link" style={{ left: `${linkL}%`, width: `${Math.max(0, linkR - linkL)}%`, borderColor: tHex }} />
                                                    )}
                                                    {segInfo.map((s, i) => {
                                                        const l = pctAt(new Date(s.start));
                                                        const w = (s.days / chartDays) * 100;
                                                        const fill = Math.max(0, Math.min(1, (filledDays - s.before) / s.days)) * 100;
                                                        return (
                                                            <div key={i} className="ps-bar" style={{ left: `${l}%`, width: `${Math.max(0.7, w)}%`, border: `0.5pt solid ${tHex}`, backgroundColor: `${tHex}26` }}>
                                                                <div className="ps-bar-fill" style={{ width: `${fill}%`, background: tHex }} />
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </td>
                                            <td className="ps-desc">
                                                {t.description && <div>{t.description}</div>}
                                                {segInfo.filter(s => s.note).map((s, i) => (
                                                    <div key={i} className="ps-note">· {s.start.slice(5).replace('-', '/')}~{s.end.slice(5).replace('-', '/')} {s.note}</div>
                                                ))}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        )}

                        {tasks.length === 0 && (
                            <div className="ps-foot ps-foot-standalone">
                                <span>다현산업 일정 플래너</span>
                                <span>출력일 {today}</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

// --- Main Components ---

// 등급별 대표 색상 (링·배지·차트 공용)
const gradeHex = (g: string) =>
    g === 'S' ? '#8b5cf6' : g === 'A' ? '#10b981' : g === 'B' ? '#3b82f6' : g === 'C' ? '#f59e0b' : g === 'D' ? '#f43f5e' : '#9ca3af';

// 점수 링 (도넛) — 종합점수를 한눈에
const ScoreRing: FC<{ score: number | null; grade: string; size?: number; stroke?: number }> = ({ score, grade, size = 44, stroke = 4 }) => {
    const r = (size - stroke) / 2;
    const circ = 2 * Math.PI * r;
    const pct = score ?? 0;
    const hex = gradeHex(grade);
    return (
        <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
            <svg width={size} height={size} className="-rotate-90">
                <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-gray-200 dark:stroke-gray-700" />
                <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} stroke={hex} strokeLinecap="round"
                    strokeDasharray={circ} strokeDashoffset={circ * (1 - pct / 100)} style={{ transition: 'stroke-dashoffset 0.7s ease' }} />
            </svg>
            <span className="absolute font-black tabular-nums" style={{ fontSize: size * 0.3, color: score === null ? '#9ca3af' : hex }}>{score ?? '-'}</span>
        </div>
    );
};

// 5각 레이더 차트 — 개인 평가 프로필
const RadarChart: FC<{ data: { label: string; value: number | null }[]; hex: string; size?: number }> = ({ data, hex, size = 200 }) => {
    const c = size / 2;
    const rMax = c - 34;
    const n = data.length;
    const angle = (i: number) => (Math.PI * 2 * i) / n - Math.PI / 2;
    const pt = (i: number, r: number): [number, number] => [c + r * Math.cos(angle(i)), c + r * Math.sin(angle(i))];
    const ringPoly = (ratio: number) => data.map((_, i) => pt(i, rMax * ratio).join(',')).join(' ');
    const valuePoly = data.map((d, i) => pt(i, Math.max(0.03, (d.value ?? 0) / 100) * rMax).join(',')).join(' ');
    return (
        <svg width={size} height={size} className="mx-auto">
            {[0.25, 0.5, 0.75, 1].map(ratio => (
                <polygon key={ratio} points={ringPoly(ratio)} fill="none" className="stroke-gray-200 dark:stroke-gray-700" strokeWidth={1} />
            ))}
            {data.map((_, i) => {
                const [x, y] = pt(i, rMax);
                return <line key={i} x1={c} y1={c} x2={x} y2={y} className="stroke-gray-200 dark:stroke-gray-700" strokeWidth={1} />;
            })}
            <polygon points={valuePoly} fill={`${hex}33`} stroke={hex} strokeWidth={2} strokeLinejoin="round" />
            {data.map((d, i) => {
                const [x, y] = pt(i, Math.max(0.03, (d.value ?? 0) / 100) * rMax);
                return <circle key={i} cx={x} cy={y} r={3} fill={hex} />;
            })}
            {data.map((d, i) => {
                const [x, y] = pt(i, rMax + 18);
                return (
                    <text key={i} x={x} y={y} textAnchor="middle" dominantBaseline="middle" className="fill-gray-500 dark:fill-gray-400" style={{ fontSize: 10, fontWeight: 800 }}>
                        {d.label} {d.value === null ? '-' : d.value}
                    </text>
                );
            })}
        </svg>
    );
};

// 개인별 평가지표 리포트 (달성률·기한준수율 등 고과 참고용)
const ReportView: FC<{
    projects: Project[];
    departments: Department[];
    employees: Employee[];
    departmentMap: Map<string, Department>;
}> = ({ projects, departments, employees, departmentMap }) => {
    const [period, setPeriod] = useState<'all' | 'month' | 'quarter' | 'year'>('all');
    const [deptFilter, setDeptFilter] = useState('all');
    const [expandedEmpId, setExpandedEmpId] = useState<string | null>(null); // 행 클릭 시 목표/정성평가 패널
    const [goals, setGoals] = useState<Goal[]>([]);
    const [evals, setEvals] = useState<Evaluation[]>([]);
    const [newGoalTitle, setNewGoalTitle] = useState('');

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const curY = today.getFullYear();
    const curQ = Math.floor(today.getMonth() / 3) + 1; // 현재 분기 (목표/정성평가 입력 기준)

    const loadExtras = useCallback(async () => {
        try {
            const [g, ev] = await Promise.all([getGoals(), getEvaluations()]);
            setGoals(Array.isArray(g) ? g : []);
            setEvals(Array.isArray(ev) ? ev : []);
        } catch (e) { console.error('평가 데이터 로드 실패', e); }
    }, []);
    useEffect(() => { loadExtras(); }, [loadExtras]);

    const { periodStart, periodEnd, periodLabel } = useMemo(() => {
        const y = today.getFullYear(), m = today.getMonth();
        if (period === 'month') return { periodStart: new Date(y, m, 1), periodEnd: new Date(y, m + 1, 0), periodLabel: `${y}년 ${m + 1}월` };
        if (period === 'quarter') { const q = Math.floor(m / 3); return { periodStart: new Date(y, q * 3, 1), periodEnd: new Date(y, q * 3 + 3, 0), periodLabel: `${y}년 ${q + 1}분기` };
        }
        if (period === 'year') return { periodStart: new Date(y, 0, 1), periodEnd: new Date(y, 11, 31), periodLabel: `${y}년` };
        return { periodStart: null as Date | null, periodEnd: null as Date | null, periodLabel: '전체 기간' };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [period]);

    // 목표/정성평가의 기간 필터 (분기 단위 데이터라 기간과 매핑: 분기/이번달 → 현재 분기)
    const inPeriodYQ = useCallback((y: number, q: number) => {
        if (period === 'all') return true;
        if (period === 'year') return y === curY;
        return y === curY && q === curQ;
    }, [period, curY, curQ]);

    const allTasks = useMemo(() => projects.flatMap(p => p.tasks || []), [projects]);

    // 목표 추가/체크/삭제, 정성평가 저장 (현재 분기 기준)
    const handleAddGoal = async (empId: string) => {
        if (!newGoalTitle.trim()) return;
        try { await addGoal(empId, curY, curQ, newGoalTitle.trim()); setNewGoalTitle(''); await loadExtras(); }
        catch (e) { console.error(e); alert('목표 추가 실패'); }
    };
    const handleToggleGoal = async (goal: Goal) => {
        try { await updateGoal(goal.id, { achieved: !goal.achieved }); await loadExtras(); }
        catch (e) { console.error(e); alert('목표 변경 실패'); }
    };
    const handleDeleteGoal = async (id: string) => {
        try { await deleteGoal(id); await loadExtras(); }
        catch (e) { console.error(e); alert('목표 삭제 실패'); }
    };
    const EVAL_ITEMS: [string, string][] = [['collab', '협업'], ['resp', '책임감'], ['quality', '업무 품질']];
    const handleEvalScore = async (empId: string, key: string, value: number) => {
        try {
            const current = evals.find(ev => ev.employeeId === empId && ev.year === curY && ev.quarter === curQ);
            const scores = { ...(current?.scores || {}), [key]: value };
            await saveEvaluation(empId, curY, curQ, scores);
            await loadExtras();
        } catch (e) { console.error(e); alert('정성평가 저장 실패'); }
    };

    const rows = useMemo(() => {
        const w = (t: Task) => t.priority || 2; // 중요도 가중치 (상3/중2/하1, 미지정=중)
        return employees
            .filter(e => deptFilter === 'all' || e.departmentId === deptFilter)
            .map(emp => {
                // 마감일(endDate)이 기간 안에 있는 태스크 기준으로 집계
                const tasks = allTasks.filter(t => {
                    if (t.employeeId !== emp.id) return false;
                    if (!periodStart || !periodEnd) return true;
                    const end = new Date(t.endDate);
                    return end >= periodStart && end <= periodEnd;
                });
                const total = tasks.length;
                const done = tasks.filter(t => t.progress === 100).length;
                const totalW = tasks.reduce((s, t) => s + w(t), 0);
                const doneW = tasks.filter(t => t.progress === 100).reduce((s, t) => s + w(t), 0);
                const avgProgress = totalW ? Math.round(tasks.reduce((s, t) => s + (t.progress || 0) * w(t), 0) / totalW) : 0;
                const due = tasks.filter(t => new Date(t.endDate) < today); // 마감이 지난 태스크
                const dueW = due.reduce((s, t) => s + w(t), 0);
                const dueDoneW = due.filter(t => t.progress === 100).reduce((s, t) => s + w(t), 0);
                const overdue = due.filter(t => t.progress !== 100).length; // 마감 지났는데 미완료 = 지연
                const achievement = totalW ? Math.round((doneW / totalW) * 100) : 0; // 달성률 (가중치 반영)
                const onTime = dueW ? Math.round((dueDoneW / dueW) * 100) : null; // 기한준수율 (가중치 반영)
                // 정량점수: 달성률 50% + 기한준수율 30% + 평균진행률 20% (기한 도래 태스크가 없으면 달성률 60% + 진행률 40%)
                const quant = total === 0 ? null : Math.round(onTime === null
                    ? achievement * 0.6 + avgProgress * 0.4
                    : achievement * 0.5 + onTime * 0.3 + avgProgress * 0.2);
                // 목표(MBO) 달성률
                const empGoals = goals.filter(g => g.employeeId === emp.id && inPeriodYQ(g.year, g.quarter));
                const goalRate = empGoals.length ? Math.round(empGoals.filter(g => g.achieved).length / empGoals.length * 100) : null;
                // 정성평가 점수 (항목 평균을 100점 환산)
                const empEvals = evals.filter(ev => ev.employeeId === emp.id && inPeriodYQ(ev.year, ev.quarter));
                const evalValues = empEvals.flatMap(ev => Object.values(ev.scores || {}));
                const qual = evalValues.length ? Math.round(evalValues.reduce((s, v) => s + v, 0) / evalValues.length / 5 * 100) : null;
                // 종합점수 = 정량 50% + 목표 30% + 정성 20% (없는 항목은 가중치 재분배)
                const parts: [number, number][] = [];
                if (quant !== null) parts.push([quant, 0.5]);
                if (goalRate !== null) parts.push([goalRate, 0.3]);
                if (qual !== null) parts.push([qual, 0.2]);
                const partsW = parts.reduce((s, [, pw]) => s + pw, 0);
                const score = parts.length ? Math.round(parts.reduce((s, [v, pw]) => s + v * pw, 0) / partsW) : null;
                const grade = score === null ? '-' : score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
                return { emp, deptName: departmentMap.get(emp.departmentId)?.name || '-', total, done, avgProgress, overdue, achievement, onTime, quant, empGoals, goalRate, qual, score, grade };
            })
            .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [employees, allTasks, deptFilter, periodStart, periodEnd, departmentMap, goals, evals, inPeriodYQ]);

    const summary = useMemo(() => {
        const active = rows.filter(r => r.total > 0);
        const totalTasks = rows.reduce((s, r) => s + r.total, 0);
        const totalDone = rows.reduce((s, r) => s + r.done, 0);
        const totalOverdue = rows.reduce((s, r) => s + r.overdue, 0);
        const avgScore = active.length ? Math.round(active.reduce((s, r) => s + (r.score || 0), 0) / active.length) : 0;
        return { totalTasks, totalDone, totalOverdue, avgScore };
    }, [rows]);

    const gradeColor = (g: string) =>
        g === 'S' ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-500/30'
        : g === 'A' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30'
        : g === 'B' ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30'
        : g === 'C' ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/30'
        : g === 'D' ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30'
        : 'bg-gray-500/10 text-gray-400 border-gray-500/20';

    const MiniBar: FC<{ value: number; colorClass: string }> = ({ value, colorClass }) => (
        <div className="flex items-center gap-2">
            <div className="w-16 h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden shrink-0">
                <div className={`h-full ${colorClass}`} style={{ width: `${value}%` }} />
            </div>
            <span className="text-xs font-black tabular-nums">{value}%</span>
        </div>
    );

    return (
        <div className="flex-grow overflow-y-auto custom-scrollbar space-y-4 pb-8">
            {/* 필터 & 인쇄 */}
            <div className="flex flex-wrap items-center gap-2">
                <div className="flex bg-gray-100 dark:bg-gray-800/80 rounded-xl p-1 border border-gray-200 dark:border-gray-700">
                    {([['all', '전체'], ['year', '올해'], ['quarter', '분기'], ['month', '이번 달']] as const).map(([key, label]) => (
                        <button key={key} onClick={() => setPeriod(key)} className={`px-4 py-2 text-xs font-black rounded-lg transition-all ${period === key ? 'bg-indigo-600 text-white shadow' : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'}`}>{label}</button>
                    ))}
                </div>
                <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)} className="bg-gray-100 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2.5 text-xs font-bold text-gray-700 dark:text-gray-200 focus:outline-none appearance-none cursor-pointer">
                    <option value="all">부서 전체</option>
                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <span className="text-xs font-bold text-gray-400 ml-1">기준: {periodLabel} 마감 태스크</span>
                <button onClick={() => window.print()} className="ml-auto px-4 py-2.5 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-black text-gray-600 dark:text-gray-300 transition-all">🖨 인쇄</button>
            </div>

            {/* 요약 카드 */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                    { label: '총 태스크', value: summary.totalTasks, color: 'text-gray-900 dark:text-white' },
                    { label: '완료', value: summary.totalDone, color: 'text-emerald-600 dark:text-emerald-400' },
                    { label: '지연', value: summary.totalOverdue, color: 'text-rose-600 dark:text-rose-400' },
                    { label: '평균 종합점수', value: summary.avgScore, color: 'text-indigo-600 dark:text-indigo-400' },
                ].map(c => (
                    <div key={c.label} className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-4">
                        <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1">{c.label}</p>
                        <p className={`text-2xl font-black tabular-nums ${c.color}`}>{c.value}</p>
                    </div>
                ))}
            </div>

            {/* TOP 3 랭킹 카드 */}
            {rows.filter(r => r.score !== null).length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {rows.filter(r => r.score !== null).slice(0, 3).map((r, i) => (
                        <div key={r.emp.id} onClick={() => setExpandedEmpId(prev => prev === r.emp.id ? null : r.emp.id)}
                            className={`relative overflow-hidden bg-white dark:bg-gray-900 border rounded-2xl p-4 flex items-center gap-4 cursor-pointer hover:shadow-lg transition-all ${i === 0 ? 'border-amber-400/60 shadow-amber-400/10 shadow-lg' : 'border-gray-200 dark:border-gray-800'}`}>
                            <div className="absolute -top-3 -right-3 text-6xl opacity-10 select-none">{i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'}</div>
                            <span className="text-3xl select-none">{i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'}</span>
                            <ScoreRing score={r.score} grade={r.grade} size={56} stroke={5} />
                            <div className="min-w-0">
                                <p className="font-black text-gray-900 dark:text-white truncate">{r.emp.name}</p>
                                <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider truncate">{r.deptName}</p>
                                <span className="inline-block mt-1 px-2 py-0.5 rounded-md text-[10px] font-black border" style={{ color: gradeHex(r.grade), borderColor: `${gradeHex(r.grade)}55`, backgroundColor: `${gradeHex(r.grade)}15` }}>{r.grade} 등급</span>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* 평가표 */}
            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="border-b border-gray-200 dark:border-gray-800 text-[10px] font-black uppercase tracking-widest text-gray-400">
                                <th className="text-left px-4 py-3">순위</th>
                                <th className="text-left px-4 py-3">이름</th>
                                <th className="text-left px-4 py-3">부서</th>
                                <th className="text-right px-4 py-3">담당</th>
                                <th className="text-left px-4 py-3">달성률</th>
                                <th className="text-left px-4 py-3">진행률</th>
                                <th className="text-right px-4 py-3">지연</th>
                                <th className="text-right px-4 py-3">기한준수</th>
                                <th className="text-right px-4 py-3">목표</th>
                                <th className="text-right px-4 py-3">정성</th>
                                <th className="text-right px-4 py-3">종합점수</th>
                                <th className="text-center px-4 py-3">등급</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <React.Fragment key={r.emp.id}>
                                <tr onClick={() => { setExpandedEmpId(prev => prev === r.emp.id ? null : r.emp.id); setNewGoalTitle(''); }} className={`border-b border-gray-100 dark:border-gray-800/50 last:border-0 hover:bg-gray-50 dark:hover:bg-white/[0.02] transition-colors cursor-pointer ${r.total === 0 && r.empGoals.length === 0 ? 'opacity-40' : ''} ${expandedEmpId === r.emp.id ? 'bg-indigo-500/5' : ''}`}>
                                    <td className="px-4 py-3 font-black text-gray-400 tabular-nums">{r.score !== null ? i + 1 : '-'}</td>
                                    <td className="px-4 py-3 font-black text-gray-900 dark:text-white"><span className="flex items-center gap-1.5">{r.emp.name}<ChevronDownIcon className={`h-3 w-3 text-gray-400 transition-transform ${expandedEmpId === r.emp.id ? 'rotate-180' : ''}`} /></span></td>
                                    <td className="px-4 py-3 text-xs font-bold text-gray-500">{r.deptName}</td>
                                    <td className="px-4 py-3 text-right font-bold tabular-nums">{r.total}</td>
                                    <td className="px-4 py-3">{r.total > 0 ? <MiniBar value={r.achievement} colorClass="bg-emerald-500" /> : <span className="text-xs text-gray-400">-</span>}</td>
                                    <td className="px-4 py-3">{r.total > 0 ? <MiniBar value={r.avgProgress} colorClass="bg-indigo-500" /> : <span className="text-xs text-gray-400">-</span>}</td>
                                    <td className={`px-4 py-3 text-right font-black tabular-nums ${r.overdue > 0 ? 'text-rose-500' : 'text-gray-400'}`}>{r.total > 0 ? r.overdue : '-'}</td>
                                    <td className="px-4 py-3 text-right font-bold tabular-nums">{r.onTime === null ? <span className="text-xs text-gray-400">-</span> : `${r.onTime}%`}</td>
                                    <td className="px-4 py-3 text-right font-bold tabular-nums">{r.goalRate === null ? <span className="text-xs text-gray-400">-</span> : <span className="text-sky-600 dark:text-sky-400">{r.goalRate}%</span>}</td>
                                    <td className="px-4 py-3 text-right font-bold tabular-nums">{r.qual === null ? <span className="text-xs text-gray-400">-</span> : <span className="text-fuchsia-600 dark:text-fuchsia-400">{r.qual}</span>}</td>
                                    <td className="px-4 py-3 text-right"><ScoreRing score={r.score} grade={r.grade} size={40} stroke={4} /></td>
                                    <td className="px-4 py-3 text-center"><span className={`inline-block min-w-[2.2rem] px-2.5 py-1.5 rounded-xl text-sm font-black border ${gradeColor(r.grade)}`}>{r.grade}</span></td>
                                </tr>
                                {expandedEmpId === r.emp.id && (
                                <tr className="border-b border-gray-100 dark:border-gray-800/50 bg-gray-50/50 dark:bg-gray-800/20">
                                    <td colSpan={12} className="px-4 py-4">
                                        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
                                            {/* 평가 프로필 (레이더 + 점수 구성) */}
                                            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500 mb-1">평가 프로필</p>
                                                <RadarChart hex={gradeHex(r.grade)} data={[
                                                    { label: '달성률', value: r.total > 0 ? r.achievement : null },
                                                    { label: '진행률', value: r.total > 0 ? r.avgProgress : null },
                                                    { label: '기한준수', value: r.onTime },
                                                    { label: '목표', value: r.goalRate },
                                                    { label: '정성', value: r.qual },
                                                ]} />
                                                <div className="space-y-1.5 mt-2">
                                                    {([['정량 (50%)', r.quant, 'bg-indigo-500'], ['목표 (30%)', r.goalRate, 'bg-sky-500'], ['정성 (20%)', r.qual, 'bg-fuchsia-500']] as const).map(([label, val, cls]) => (
                                                        <div key={label} className="flex items-center gap-2">
                                                            <span className="text-[10px] font-black text-gray-500 w-16 shrink-0">{label}</span>
                                                            <div className="flex-grow h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                                                                <div className={`h-full ${cls} transition-all duration-500`} style={{ width: `${val ?? 0}%` }} />
                                                            </div>
                                                            <span className="text-[11px] font-black tabular-nums w-8 text-right">{val ?? '-'}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            {/* 분기 목표 (MBO) */}
                                            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-2">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-sky-500 mb-2">{curY}년 {curQ}분기 목표 (MBO)</p>
                                                {goals.filter(g => g.employeeId === r.emp.id && g.year === curY && g.quarter === curQ).map(g => (
                                                    <div key={g.id} className="flex items-center gap-2 group/goal">
                                                        <button onClick={() => handleToggleGoal(g)} className={`w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition-all ${g.achieved ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-gray-300 dark:border-gray-600 hover:border-emerald-400'}`}>{g.achieved && '✓'}</button>
                                                        <span className={`text-sm font-bold flex-grow ${g.achieved ? 'line-through text-gray-400' : 'text-gray-800 dark:text-gray-200'}`}>{g.title}</span>
                                                        <button onClick={() => handleDeleteGoal(g.id)} className="p-1 text-gray-300 hover:text-red-500 opacity-0 group-hover/goal:opacity-100 transition-all"><XMarkIcon className="h-4 w-4" /></button>
                                                    </div>
                                                ))}
                                                {goals.filter(g => g.employeeId === r.emp.id && g.year === curY && g.quarter === curQ).length === 0 && (
                                                    <p className="text-xs text-gray-400 font-medium">등록된 목표가 없습니다. 분기 초에 핵심 목표 2~3개를 등록하세요.</p>
                                                )}
                                                <div className="flex gap-2 pt-1">
                                                    <input type="text" value={newGoalTitle} onChange={e => setNewGoalTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddGoal(r.emp.id); } }} placeholder="새 목표 입력" className="flex-grow bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs text-gray-900 dark:text-white focus:ring-1 focus:ring-sky-500 outline-none" />
                                                    <button onClick={() => handleAddGoal(r.emp.id)} className="px-3 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg transition-colors"><PlusIcon className="h-4 w-4" /></button>
                                                </div>
                                            </div>
                                            {/* 정성평가 */}
                                            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-3">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-fuchsia-500 mb-2">{curY}년 {curQ}분기 정성평가 (관리자)</p>
                                                {EVAL_ITEMS.map(([key, label]) => {
                                                    const cur = evals.find(ev => ev.employeeId === r.emp.id && ev.year === curY && ev.quarter === curQ);
                                                    const val = (cur?.scores || {})[key] || 0;
                                                    return (
                                                        <div key={key} className="flex items-center justify-between gap-3">
                                                            <span className="text-sm font-bold text-gray-700 dark:text-gray-300 w-20 shrink-0">{label}</span>
                                                            <div className="flex gap-1">
                                                                {[1, 2, 3, 4, 5].map(n => (
                                                                    <button key={n} onClick={() => handleEvalScore(r.emp.id, key, n)} className={`w-8 h-8 rounded-lg text-xs font-black transition-all ${val >= n ? 'bg-fuchsia-500 text-white shadow' : 'bg-gray-100 dark:bg-gray-800 text-gray-400 hover:bg-fuchsia-500/20'}`}>{n}</button>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                                <p className="text-[10px] text-gray-400 font-medium pt-1">항목별 1~5점 · 클릭 즉시 저장됩니다</p>
                                            </div>
                                        </div>
                                    </td>
                                </tr>
                                )}
                                </React.Fragment>
                            ))}
                            {rows.length === 0 && (
                                <tr><td colSpan={12} className="px-4 py-10 text-center text-sm font-bold text-gray-400">표시할 직원이 없습니다.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* 산정 기준 안내 */}
            <div className="bg-gray-100/70 dark:bg-gray-800/40 border border-gray-200 dark:border-gray-800 rounded-2xl p-4 text-[11px] leading-relaxed text-gray-500 dark:text-gray-400 font-medium space-y-1">
                <p className="font-black text-gray-600 dark:text-gray-300 uppercase tracking-widest text-[10px] mb-1.5">산정 기준</p>
                <p>· 모든 태스크 지표는 <b>중요도 가중치</b>(상 3 / 중 2 / 하 1)를 반영해 계산합니다. <b>달성률</b> = 완료 가중치 ÷ 전체 가중치 · <b>기한준수</b> = 마감 지난 태스크 중 완료 비율 · <b>지연</b> = 마감 초과 미완료 건수</p>
                <p>· <b>정량점수</b> = 달성률 50% + 기한준수 30% + 진행률 20% · <b>목표</b> = 분기 목표(MBO) 달성률 · <b>정성</b> = 관리자 평가(협업·책임감·업무품질, 1~5점) 100점 환산</p>
                <p>· <b>종합점수</b> = 정량 50% + 목표 30% + 정성 20% (미입력 항목은 가중치를 재분배) · <b>등급</b> = S(90+) / A(80+) / B(70+) / C(60+) / D</p>
                <p>· 행을 클릭하면 해당 직원의 분기 목표와 정성평가를 입력할 수 있습니다. 기간 필터는 태스크 마감일 기준이며, 고과 반영 시 참고 자료로 활용하세요.</p>
            </div>
        </div>
    );
};

const Header: FC<{
    departments: Department[];
    filter: { departmentId: string; employeeId: string };
    setFilter: React.Dispatch<React.SetStateAction<{ departmentId: string; employeeId: string }>>;
    viewStartDate: Date;
    setViewStartDate: React.Dispatch<React.SetStateAction<Date>>;
    viewMode: PlannerViewMode;
    setViewMode: (m: PlannerViewMode) => void;
    onOpenSettings: () => void;
    activeView: 'gantt' | 'report';
    setActiveView: React.Dispatch<React.SetStateAction<'gantt' | 'report'>>;
    isOnline: boolean;
    isDarkMode: boolean;
    toggleDarkMode: () => void;
}> = ({ departments, filter, setFilter, viewStartDate, setViewStartDate, viewMode, setViewMode, onOpenSettings, activeView, setActiveView, isOnline, isDarkMode, toggleDarkMode }) => {
    const employeesInSelectedDept = useMemo(() => {
        if (filter.departmentId === 'all' || !departments) return [];
        return departments.find(d => d.id === filter.departmentId)?.employees || [];
    }, [filter.departmentId, departments]);

    // 이동 단위는 보기 모드를 따른다 (일간 1주, 주간 4주, 월간 3개월)
    const handleDateShift = (dir: number) => setViewStartDate(currentDate => {
        if (viewMode === 'month') {
            const d = new Date(currentDate);
            d.setMonth(d.getMonth() + dir * 3);
            return snapToViewMode(d, 'month');
        }
        return addDays(currentDate, dir * (viewMode === 'week' ? 28 : 7));
    });
    const goToToday = () => {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        setViewStartDate(viewMode === 'day' ? addDays(today, -2) : snapToViewMode(today, viewMode));
    };

    // 달력 아이콘으로 특정 날짜로 바로 이동 (오늘 버튼과 동일하게 선택일이 앞에서 3번째 칸에 오도록 -2일)
    const [isJumpOpen, setIsJumpOpen] = useState(false);
    const jumpAnchor = formatDate(addDays(viewStartDate, 2));
    const handleJump = (dstr: string) => {
        const d = new Date(dstr);
        d.setHours(0, 0, 0, 0);
        setViewStartDate(viewMode === 'day' ? addDays(d, -2) : snapToViewMode(d, viewMode));
    };

    return (
        <header className="bg-white/90 dark:bg-gray-900/90 backdrop-blur-xl p-3 sm:p-5 border-b border-gray-200 dark:border-gray-800 sticky top-0 z-40 transition-colors duration-300">
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-5">
                <div className="flex items-center gap-4">
                    <div className={`p-3 rounded-2xl shadow-lg transition-colors ${isOnline ? 'bg-indigo-600 shadow-indigo-600/30' : 'bg-gray-200 dark:bg-gray-700 shadow-gray-300 dark:shadow-gray-700/30'}`}>
                        <CalendarIcon className={`h-6 w-6 ${isOnline ? 'text-white' : 'text-gray-500 dark:text-gray-300'}`} />
                    </div>
                    <div>
                        <h1 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white tracking-tight">다현산업 <span className="text-indigo-600 dark:text-indigo-400">일정 플래너</span></h1>
                        <div className="flex items-center gap-2">
                             <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">Team Productivity Suite</p>
                             {isOnline && <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-[9px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"/>Live Sync</span>}
                        </div>
                    </div>
                    <div className="flex items-center ml-2 gap-2">
                        <button onClick={toggleDarkMode} className="p-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-indigo-500/20 text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all border border-gray-200 dark:border-gray-700 hover:border-indigo-500/50 shadow-inner group">
                            {isDarkMode ? <SunIcon className="h-5 w-5" /> : <MoonIcon className="h-5 w-5" />}
                        </button>
                        <button onClick={() => setActiveView(v => v === 'report' ? 'gantt' : 'report')} title="평가 리포트" className={`p-2.5 rounded-xl transition-all border shadow-inner ${activeView === 'report' ? 'bg-indigo-600 text-white border-indigo-500 shadow-lg shadow-indigo-500/30' : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-indigo-500/20 text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 border-gray-200 dark:border-gray-700 hover:border-indigo-500/50'}`}>
                            <ChartBarIcon className="h-5 w-5" />
                        </button>
                        <button onClick={onOpenSettings} className="p-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-indigo-500/20 text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all border border-gray-200 dark:border-gray-700 hover:border-indigo-500/50 shadow-inner group">
                            <CogIcon className="h-5 w-5 group-hover:rotate-90 transition-transform duration-700" />
                        </button>
                    </div>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4 w-full lg:w-auto">
                    <div className="flex gap-2 flex-grow sm:flex-grow-0 overflow-x-auto pb-1 sm:pb-0 no-scrollbar">
                        <div className="flex items-center bg-gray-100 dark:bg-gray-800/80 rounded-xl px-3 border border-gray-200 dark:border-gray-700 shrink-0 transition-colors">
                            <FilterIcon className="h-4 w-4 text-indigo-500 dark:text-indigo-400 mr-3"/>
                            <select value={filter.departmentId} onChange={e => setFilter({ departmentId: e.target.value, employeeId: 'all' })} className="bg-transparent py-3 pl-1 pr-8 text-sm font-bold text-gray-700 dark:text-gray-200 rounded-xl focus:outline-none appearance-none cursor-pointer">
                                <option value="all">부서 전체</option>
                                {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                            </select>
                        </div>
                        <div className="flex items-center bg-gray-100 dark:bg-gray-800/80 rounded-xl px-3 border border-gray-200 dark:border-gray-700 shrink-0 transition-colors">
                            <select value={filter.employeeId} onChange={e => setFilter(f => ({ ...f, employeeId: e.target.value }))} disabled={filter.departmentId === 'all'} className="bg-transparent py-3 pl-1 pr-8 text-sm font-bold text-gray-700 dark:text-gray-200 rounded-xl focus:outline-none disabled:opacity-30 appearance-none cursor-pointer">
                                <option value="all">직원 전체</option>
                                {employeesInSelectedDept.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                            </select>
                        </div>
                    </div>
                    <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800/80 rounded-2xl p-1 border border-gray-200 dark:border-gray-700/50 shrink-0 transition-colors">
                        {([['day', '일간'], ['week', '주간'], ['month', '월간']] as const).map(([m, label]) => (
                            <button key={m} onClick={() => setViewMode(m)} title={`${label} 보기`} className={`px-3.5 py-2 text-xs font-black rounded-xl transition-all ${viewMode === m ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/20' : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'}`}>{label}</button>
                        ))}
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-3 bg-white/50 dark:bg-gray-800/40 rounded-2xl p-1.5 border border-gray-200 dark:border-gray-700/50 transition-colors">
                        <button onClick={() => handleDateShift(-1)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 transition-all text-gray-400 hover:text-gray-900 dark:hover:text-white active:scale-90"><ChevronLeftIcon className="h-5 w-5" /></button>
                        <button onClick={goToToday} className="flex items-center gap-2.5 px-5 py-2.5 text-xs font-black uppercase tracking-widest rounded-xl bg-gray-100 dark:bg-gray-700/50 hover:bg-gray-200 dark:hover:bg-gray-700 transition-all text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white shadow-sm">오늘</button>
                        <div className="relative">
                            <button onClick={() => setIsJumpOpen(v => !v)} title="특정 날짜로 이동" className={`p-2.5 rounded-xl transition-all active:scale-90 ${isJumpOpen ? 'bg-indigo-500/20 text-indigo-600 dark:text-indigo-400' : 'hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-900 dark:hover:text-white'}`}><CalendarIcon className="h-5 w-5" /></button>
                            {isJumpOpen && (
                                <>
                                    <div className="fixed inset-0 z-40" onClick={() => setIsJumpOpen(false)} />
                                    <div className="absolute right-0 top-full mt-2 z-50 w-72 bg-white dark:bg-gray-800 rounded-xl shadow-2xl border border-gray-200 dark:border-gray-700">
                                        <RangeCalendar single startDate={jumpAnchor} endDate={jumpAnchor} onChange={(s) => handleJump(s)} onComplete={() => setIsJumpOpen(false)} />
                                    </div>
                                </>
                            )}
                        </div>
                        <button onClick={() => handleDateShift(1)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 transition-all text-gray-400 hover:text-gray-900 dark:hover:text-white active:scale-90"><ChevronRightIcon className="h-5 w-5" /></button>
                    </div>
                </div>
            </div>
        </header>
    );
};

const TimelineHeader: FC<{ columns: TimelineColumn[]; todayString: string; pxPerDay: number; viewMode: PlannerViewMode; fontSize: number }> = ({ columns, todayString, pxPerDay, viewMode, fontSize }) => {
    return (
        <div className="flex" style={{ height: '100%' }}>
            {columns.map((col, index) => {
                const { top, bottom } = columnLabels(col, viewMode);
                const isToday = columnHasToday(col, todayString);
                // 일간은 주말, 주간·월간은 한 칸씩 번갈아 음영
                const dim = viewMode === 'day' ? (col.start.getDay() === 0 || col.start.getDay() === 6) : index % 2 === 1;
                return (
                    <div key={index} className={`flex-shrink-0 flex flex-col items-center justify-center overflow-hidden border-r border-gray-200 dark:border-gray-800 ${dim ? 'bg-gray-100/50 dark:bg-gray-800/40' : ''} ${isToday ? 'bg-yellow-100 dark:bg-yellow-400/10' : ''}`} style={{ width: col.days * pxPerDay }}>
                        <div className={`leading-tight uppercase opacity-50 font-black mb-0.5 whitespace-nowrap`} style={{ fontSize: fontSize * 0.8 }}>{top}</div>
                        <div className={`font-black whitespace-nowrap ${isToday ? 'text-yellow-600 dark:text-yellow-400 animate-pulse' : 'text-gray-700 dark:text-gray-300'}`} style={{ fontSize: fontSize }}>{bottom}</div>
                    </div>
                );
            })}
        </div>
    );
};

const TaskBar: FC<{
    task: Task;
    viewStartDate: Date;
    onProgressChange: (newProgress: number) => void;
    employeeMap: Map<string, Employee>;
    departmentMap: Map<string, Department>;
    dayWidth: number;
    barHeight: number;
    fontSize: number;
}> = ({ task, viewStartDate, onProgressChange, employeeMap, departmentMap, dayWidth, barHeight, fontSize }) => {
    const barRef = useRef<HTMLDivElement>(null);
    const isDraggingRef = useRef(false);
    const startDate = new Date(task.startDate);
    const endDate = new Date(task.endDate);

    // 일정 목록: 저장된 segments가 있으면 사용, 없으면 시작~종료 단일 구간
    // daysBefore = 앞선 일정들의 총 일수 → 진행률을 전체 일정 기준으로 배분하는 데 사용
    let cumulativeDays = 0;
    const segments = (Array.isArray(task.segments) && task.segments.length > 0
        ? [...task.segments].sort((a, b) => a.start.localeCompare(b.start))
        : [{ start: formatDate(startDate), end: formatDate(endDate) }]
    ).map(s => {
        const sd = new Date(s.start), ed = new Date(s.end);
        const durDays = getDaysBetween(sd, ed);
        const daysBefore = cumulativeDays;
        cumulativeDays += durDays;
        return {
            ...s,
            durDays,
            daysBefore,
            left: (getDaysBetween(viewStartDate, sd) - 1) * dayWidth,
            width: getDaysBetween(sd, ed) * dayWidth - 4
        };
    });
    const totalDays = cumulativeDays || 1;
    // 진행률(%)을 일수로 환산 → 각 구간이 날짜만큼 순서대로 채워짐
    const filledDays = (task.progress / 100) * totalDays;
    const segmentFill = (s: { daysBefore: number; durDays: number }) =>
        Math.max(0, Math.min(1, (filledDays - s.daysBefore) / s.durDays)) * 100;

    const left = segments[0].left;
    const lastSeg = segments[segments.length - 1];
    const width = lastSeg.left + lastSeg.width - left;
    if (left + width < 0) return null;

    const employee = employeeMap.get(task.employeeId);
    const department = employee ? departmentMap.get(employee.departmentId) : undefined;
    const hex = colorToHex(task.color);

    const tooltipContent = (
        <div className="space-y-3 w-64 p-1">
            <p className="font-black text-lg text-indigo-600 dark:text-indigo-300 tracking-tight leading-tight">{task.name}</p>
            <div className="text-[11px] text-gray-500 dark:text-gray-400 space-y-2 font-bold uppercase tracking-wider">
                <div className="flex items-center justify-between"><span className="opacity-50">담당</span> <span>{employee?.name} ({department?.name})</span></div>
                {segments.length > 1
                    ? <div className="space-y-1">{segments.map((s, i) => (
                        <div key={i}>
                            <div className="flex items-center justify-between gap-2">
                                <span className="opacity-50">일정 {i + 1}</span>
                                <span className="flex items-center gap-1.5">{s.start} ~ {s.end}
                                    <span className="text-gray-900 dark:text-white tabular-nums">{Math.round(segmentFill(s))}%</span>
                                </span>
                            </div>
                            {s.note && <p className="normal-case tracking-normal text-gray-700 dark:text-gray-200 font-medium pl-2 mt-0.5">· {s.note}</p>}
                        </div>
                    ))}</div>
                    : <>
                        <div className="flex items-center justify-between"><span className="opacity-50">기간</span> <span>{formatDate(startDate)} ~ {formatDate(endDate)}</span></div>
                        {segments[0].note && <p className="normal-case tracking-normal text-gray-700 dark:text-gray-200 font-medium">· {segments[0].note}</p>}
                    </>}
                <div className="pt-2">
                    <div className="flex items-center justify-between mb-1.5"><span className="opacity-50">진행률</span> <span className="text-gray-900 dark:text-white">{task.progress}%</span></div>
                    <div className="w-full h-1.5 bg-gray-200 dark:bg-gray-800 rounded-full overflow-hidden">
                        <div className={`h-full ${task.color} opacity-80`} style={{ width: `${task.progress}%` }}></div>
                    </div>
                </div>
            </div>
            {task.description && (
                <div className="pt-3 border-t border-gray-200 dark:border-gray-700 mt-2">
                    <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed font-medium">{task.description}</p>
                </div>
            )}
        </div>
    );

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        if (window.matchMedia("(pointer: coarse)").matches) return;
        e.preventDefault(); e.stopPropagation();
        isDraggingRef.current = true;
        const updateProgress = (clientX: number) => {
            if(!barRef.current) return;
            const rect = barRef.current.getBoundingClientRect();
            // 마우스 위치를 타임라인 절대 좌표로 환산 후, 해당 날짜까지의 누적 일수로 진행률 계산
            const absX = (clientX - rect.left) + left;
            let dayPos = totalDays; // 마지막 구간보다 오른쪽이면 100%
            for (const s of segments) {
                if (absX < s.left) { dayPos = s.daysBefore; break; }            // 구간 사이 공백 → 앞 구간 끝까지
                if (absX <= s.left + s.width) {                                  // 구간 내부 → 날짜 비례
                    dayPos = s.daysBefore + Math.min(s.durDays, (absX - s.left) / dayWidth);
                    break;
                }
            }
            // 날짜(일) 경계로 스냅 → 진행률이 항상 특정 날짜와 일치
            dayPos = Math.max(0, Math.min(totalDays, Math.round(dayPos)));
            onProgressChange(Math.round((dayPos / totalDays) * 100));
        };
        const handleMouseMove = (moveEvent: MouseEvent) => { if (isDraggingRef.current) updateProgress(moveEvent.clientX); };
        const handleMouseUp = () => { isDraggingRef.current = false; document.removeEventListener('mousemove', handleMouseMove); document.removeEventListener('mouseup', handleMouseUp); };
        document.addEventListener('mousemove', handleMouseMove); document.addEventListener('mouseup', handleMouseUp);
    };

    const textOffset = `max(0px, calc(var(--gantt-scroll-left, 0px) - ${left}px))`;
    const visibleBarWidth = `calc(${width}px - ${textOffset})`;

    return (
        <div className="absolute top-1/2 -translate-y-1/2" style={{ left, height: barHeight }}>
            <div style={{ width: Math.max(0, width), height: '100%' }}>
                <Tooltip content={tooltipContent}>
                    <div ref={barRef} onMouseDown={handleMouseDown} className="relative w-full h-full cursor-pointer group">
                        {/* 일정이 나눠져 있으면 구간 사이를 점선으로 연결해 같은 태스크임을 표시 */}
                        {segments.length > 1 && (
                            <div className="absolute top-1/2 -translate-y-1/2 w-full border-t-2 border-dashed pointer-events-none" style={{ borderColor: hex, opacity: 0.55 }} />
                        )}
                        {segments.map((s, i) => (
                            <div key={i} className="absolute top-0 h-full rounded-xl bg-white dark:bg-gray-800/90 shadow-md dark:shadow-2xl group-hover:ring-2 group-hover:ring-indigo-500/40 dark:group-hover:ring-white/40 transition-all duration-300 flex items-center overflow-hidden border border-gray-200 dark:border-white/5" style={{ left: s.left - left, width: Math.max(6, s.width) }}>
                                <div className={`h-full ${task.color} pointer-events-none transition-all duration-500 opacity-80 dark:opacity-70`} style={{ width: `${segmentFill(s)}%` }}></div>
                                {/* 첫 구간은 태스크명이 겹치므로 두 번째 구간부터 일정 내용 표시 */}
                                {i > 0 && s.note && (
                                    <div className="absolute inset-0 flex items-center px-3 pointer-events-none">
                                        <span className="font-bold text-gray-700 dark:text-white truncate drop-shadow-sm tracking-tight" style={{ fontSize: Math.max(9, fontSize - 1) }}>{s.note}</span>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </Tooltip>
            </div>
            <div className="absolute top-0 h-full flex items-center pointer-events-none" style={{ transform: `translateX(${textOffset})`}}>
                <span className="font-black text-gray-700 dark:text-white px-4 truncate drop-shadow-sm dark:drop-shadow-xl tracking-tight mix-blend-difference dark:mix-blend-normal" style={{ maxWidth: visibleBarWidth, fontSize }}>
                    {task.name}
                </span>
            </div>
        </div>
    );
};

const ProjectBar: FC<{ project: Project; viewStartDate: Date; dayWidth: number; barHeight: number; fontSize: number }> = ({ project, viewStartDate, dayWidth, barHeight, fontSize }) => {
    if (project.tasks.length === 0) return null;
    const startDates = project.tasks.map(t => new Date(t.startDate));
    const endDates = project.tasks.map(t => new Date(t.endDate));
    const projectStartDate = new Date(Math.min(...startDates.map(d => d.getTime())));
    const projectEndDate = new Date(Math.max(...endDates.map(d => d.getTime())));
    const totalProgress = project.tasks.reduce((sum, task) => sum + (task.progress || 0), 0);
    const averageProgress = project.tasks.length > 0 ? Math.round(totalProgress / project.tasks.length) : 0;
    const startOffsetDays = getDaysBetween(viewStartDate, projectStartDate) - 1;
    const durationDays = getDaysBetween(projectStartDate, projectEndDate);
    const left = startOffsetDays * dayWidth;
    const width = Math.max(6, durationDays * dayWidth - 4);
    // Removed strict max-width check
    if (left + width < 0) return null;

    const textOffset = `max(0px, calc(var(--gantt-scroll-left, 0px) - ${left}px))`;
    const visibleBarWidth = `calc(${width}px - ${textOffset})`;
    const hex = colorToHex(project.color);

    return (
        <div className="absolute top-1/2 -translate-y-1/2 flex items-center" style={{ left, height: barHeight, width: Math.max(0, width) }}>
            <Tooltip content={<div className="text-xs p-2 font-black uppercase tracking-wider" style={{ color: hex }}>{project.name} <br/><span className="text-gray-900 dark:text-white">{averageProgress}% COMPLETE</span></div>}>
                <div className="relative w-full h-full flex items-center group cursor-pointer">
                    {/* Glow & Track Background */}
                    <div className="absolute inset-0 blur-xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-500" style={{ backgroundColor: `${hex}33` }} />

                    <div className="relative w-full h-full flex items-center justify-center">
                        {/* Horizontal Body (The Track) - Thick body with border */}
                        <div className="absolute w-full h-8 bg-white dark:bg-gray-900/90 border border-gray-300 rounded-sm overflow-hidden shadow-lg backdrop-blur-sm z-10 dark:border-transparent" style={{ borderColor: `${hex}80` }}>
                            {/* Inner Progress Fill */}
                            <div className="h-full transition-all duration-700 relative" style={{ width: `${averageProgress}%`, backgroundColor: hex }}>
                                <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent -translate-x-full animate-[shimmer_2s_infinite]"></div>
                            </div>
                        </div>

                        {/* Traditional Gantt Brackets (Summary Marks) */}
                        {/* Start (Left) Bracket */}
                        <div className="absolute left-0 top-1/2 -translate-y-1/2 h-10 w-[6px] border-l-4 border-t-4 border-b-4 rounded-l-sm z-20" style={{ borderColor: hex }}></div>

                        {/* End (Right) Bracket */}
                        <div className="absolute right-0 top-1/2 -translate-y-1/2 h-10 w-[6px] border-r-4 border-t-4 border-b-4 rounded-r-sm z-20" style={{ borderColor: hex }}></div>
                    </div>

                    {/* Project Label Overlay — 바 너비를 벗어나는 글자는 숨김 */}
                    <div className="absolute top-0 left-0 h-full w-full overflow-hidden pointer-events-none z-30">
                        <div className="h-full flex items-center" style={{ transform: `translateX(${textOffset})` }}>
                            <span className="font-bold text-gray-900 dark:text-white px-3 tracking-tight whitespace-nowrap overflow-hidden text-ellipsis drop-shadow-[0_2px_4px_rgba(255,255,255,0.8)] dark:drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]" style={{ maxWidth: visibleBarWidth, fontSize: fontSize + 1 }}>
                                {project.name} <span className="ml-1" style={{ color: hex }}>{averageProgress}%</span>
                            </span>
                        </div>
                    </div>
                </div>
            </Tooltip>
        </div>
    );
};

const TimelineGridBackground: FC<{ columns: TimelineColumn[]; todayString: string; sidebarWidth: number; pxPerDay: number; viewMode: PlannerViewMode }> = ({ columns, todayString, sidebarWidth, pxPerDay, viewMode }) => (
    <div className="absolute top-0 left-0 h-full w-full flex pointer-events-none" style={{ zIndex: 0 }}>
        <div style={{ width: sidebarWidth, minWidth: sidebarWidth }}></div>
        <div className="flex-grow flex h-full">
            {columns.map((col, index) => {
                const dim = viewMode === 'day' ? (col.start.getDay() === 0 || col.start.getDay() === 6) : index % 2 === 1;
                const isToday = columnHasToday(col, todayString);
                const w = col.days * pxPerDay;
                return (
                    <div key={index} className={`h-full border-r border-gray-200/60 dark:border-gray-800/40 ${dim ? 'bg-gray-50/50 dark:bg-gray-800/10' : ''} ${isToday ? 'bg-yellow-50/50 dark:bg-yellow-400/5' : ''}`} style={{ width: w, minWidth: w }} />
                );
            })}
        </div>
    </div>
);

const GanttView: FC<{
    projects: Project[];
    timelineDates: Date[];
    viewMode: PlannerViewMode;
    viewStartDate: Date;
    todayString: string;
    employeeMap: Map<string, Employee>;
    departmentMap: Map<string, Department>;
    expandedProjects: Record<string, boolean>;
    toggleProjectExpansion: (projectId: string) => void;
    onAddTaskClick: (projectId: string) => void;
    onAddProjectClick: () => void;
    onTaskProgressChange: (projectId: string, taskId: string, progress: number) => void;
    onEditProject: (project: Project) => void;
    onDeleteProject: (project: Project) => void;
    onPrintProject: (project: Project) => void;
    onEditTask: (task: Task, projectId: string) => void;
    onDeleteTask: (task: Task, projectId: string) => void;
    columnWidths: typeof DEFAULT_COLUMN_WIDTHS;
    setColumnWidths: React.Dispatch<React.SetStateAction<typeof DEFAULT_COLUMN_WIDTHS>>;
    onReorderProjects: (draggedId: string, targetId: string) => void;
    onReorderTasks: (projectId: string, draggedId: string, targetId: string) => void;
    uiSettings: UISettings;
}> = ({ projects, timelineDates, viewMode, viewStartDate, todayString, employeeMap, departmentMap, expandedProjects, toggleProjectExpansion, onAddTaskClick, onAddProjectClick, onTaskProgressChange, onEditProject, onDeleteProject, onPrintProject, onEditTask, onDeleteTask, columnWidths, setColumnWidths, onReorderProjects, onReorderTasks, uiSettings }) => {
    
    const [draggedProjectId, setDraggedProjectId] = useState<string | null>(null);
    const [draggedTaskId, setDraggedTaskId] = useState<{pid: string, tid: string} | null>(null);
    const [dropTargetId, setDropTargetId] = useState<string | null>(null);
    const [scrollLeft, setScrollLeft] = useState(0);
    const [isMobile, setIsMobile] = useState(false);
    useEffect(() => { const checkMobile = () => setIsMobile(window.innerWidth < 768); checkMobile(); window.addEventListener('resize', checkMobile); return () => window.removeEventListener('resize', checkMobile); }, []);
    const visibleColumnWidths = useMemo<typeof DEFAULT_COLUMN_WIDTHS>(() => isMobile ? { project: Math.max(140, columnWidths.project * 0.7), department: 0, author: 0, progress: 0 } : columnWidths, [isMobile, columnWidths]);
    const sidebarWidth = (Object.values(visibleColumnWidths) as number[]).reduce((sum, width) => sum + width, 0);
    const pxPerDay = pxPerDayFor(viewMode, uiSettings.dayWidth);
    const timelineColumns = useMemo(() => buildTimelineColumns(timelineDates, viewMode), [timelineDates, viewMode]);
    const timelineWidth: number = timelineDates.length * pxPerDay;

    const handleResizeMouseDown = (e: React.MouseEvent, columnKey: keyof typeof columnWidths) => {
        if (isMobile) return; e.preventDefault(); e.stopPropagation();
        const startX = e.clientX; const startWidth: number = columnWidths[columnKey];
        const handleMouseMove = (mv: MouseEvent) => setColumnWidths(prev => ({ ...prev, [columnKey]: Math.max(MIN_COLUMN_WIDTH, startWidth + (mv.clientX - startX)) }));
        const handleMouseUp = () => { document.removeEventListener('mousemove', handleMouseMove); document.removeEventListener('mouseup', handleMouseUp); };
        document.addEventListener('mousemove', handleMouseMove); document.addEventListener('mouseup', handleMouseUp);
    };

    const handleScroll = (e: React.UIEvent<HTMLDivElement>) => { const sl = e.currentTarget.scrollLeft; e.currentTarget.style.setProperty('--gantt-scroll-left', `${sl}px`); setScrollLeft(sl); };

    if (projects.length === 0) return <div className="absolute inset-0 flex flex-col items-center justify-center text-gray-500 gap-4"><FilterIcon className="h-12 w-12 opacity-20" /><p className="font-bold tracking-tight">일치하는 결과가 없습니다.</p></div>;

    return (
        <div onScroll={handleScroll} className="flex-grow overflow-auto border border-gray-200 dark:border-gray-800 rounded-3xl shadow-inner bg-white/40 dark:bg-gray-950/40 relative no-scrollbar transition-colors">
            <div style={{ width: sidebarWidth + timelineWidth, position: 'relative' }}>
                <div className="flex flex-shrink-0 sticky top-0 z-20 bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl transition-colors" style={{ height: uiSettings.rowHeight }}>
                    <div style={{ width: sidebarWidth, minWidth: sidebarWidth }} className="flex items-center text-[9px] uppercase font-black text-gray-500 border-r border-b border-gray-200 dark:border-gray-800 sticky left-0 z-30 bg-gray-50 dark:bg-gray-900 transition-colors">
                        <div style={{ width: visibleColumnWidths.project }} className="px-5 flex items-center justify-between h-full relative">
                            <span>NAME / TASK</span>
                            <button onClick={onAddProjectClick} className="p-1.5 rounded-lg text-indigo-500 dark:text-indigo-400 hover:bg-indigo-500/10 dark:hover:bg-indigo-400/20 active:scale-90 transition-all"><PlusIcon className="h-3.5 w-3.5" /></button>
                            {!isMobile && <Resizer onMouseDown={e => handleResizeMouseDown(e, 'project')} />}
                        </div>
                        {visibleColumnWidths.department > 0 && <div style={{ width: visibleColumnWidths.department }} className="px-5 border-l border-gray-200 dark:border-gray-800 h-full flex items-center relative truncate"><span>DEPT</span><Resizer onMouseDown={e => handleResizeMouseDown(e, 'department')} /></div>}
                        {visibleColumnWidths.author > 0 && <div style={{ width: visibleColumnWidths.author }} className="px-5 border-l border-gray-200 dark:border-gray-800 h-full flex items-center relative truncate"><span>OWNER</span><Resizer onMouseDown={e => handleResizeMouseDown(e, 'author')} /></div>}
                        {visibleColumnWidths.progress > 0 && <div style={{ width: visibleColumnWidths.progress }} className="px-5 border-l border-gray-200 dark:border-gray-800 h-full flex items-center relative truncate"><span>PROG</span><Resizer onMouseDown={e => handleResizeMouseDown(e, 'progress')} /></div>}
                    </div>
                    <div className="border-b border-gray-200 dark:border-gray-800 flex-grow"><TimelineHeader columns={timelineColumns} todayString={todayString} pxPerDay={pxPerDay} viewMode={viewMode} fontSize={uiSettings.headerFontSize} /></div>
                </div>

                <div className="relative">
                     <TimelineGridBackground columns={timelineColumns} todayString={todayString} sidebarWidth={sidebarWidth} pxPerDay={pxPerDay} viewMode={viewMode} />
                    {projects.map(project => {
                        const isExpanded = expandedProjects[project.id] ?? true;
                        const totalProgress = project.tasks.reduce((sum, task) => sum + (task.progress || 0), 0);
                        const averageProgress = project.tasks.length > 0 ? Math.round(totalProgress / project.tasks.length) : 0;
                        return (
                        <div key={project.id} className="relative" onDragOver={e => e.preventDefault()} onDrop={e => {
                            const pId = e.dataTransfer.getData('projectId');
                            const targetPId = project.id;
                            if (pId && pId !== targetPId) onReorderProjects(pId, targetPId);
                        }}>
                            <div className={`flex items-center hover:bg-indigo-500/[0.03] group transition-all duration-300 border-b border-gray-200 dark:border-gray-800/40`} style={{ height: uiSettings.rowHeight }}>
                                <div style={{ width: sidebarWidth, minWidth: sidebarWidth }} className="flex border-r border-gray-200 dark:border-gray-800 sticky left-0 z-10 bg-white/90 dark:bg-gray-900/90 backdrop-blur-md h-full shadow-sm dark:shadow-2xl transition-colors">
                                    <div style={{ width: visibleColumnWidths.project }} className="flex items-center pl-1 pr-2 sm:pr-5 text-sm font-black text-gray-800 dark:text-gray-100 truncate tracking-tight">
                                        {!isMobile && <div draggable onDragStart={(e) => { e.dataTransfer.setData('projectId', project.id); setDraggedProjectId(project.id); }} onDragEnd={() => {setDraggedProjectId(null); setDropTargetId(null);}} className="cursor-move py-1 mr-0.5 -ml-0.5 text-gray-400 hover:text-gray-900 dark:text-gray-600 dark:hover:text-white transition-colors"><GripVerticalIcon className="h-4 w-3" /></div>}
                                        <div className="flex-grow flex items-center cursor-pointer truncate" onClick={() => toggleProjectExpansion(project.id)}>
                                            <ChevronDownIcon className={`h-3.5 w-3.5 mr-1.5 transition-transform duration-500 ${isExpanded ? 'rotate-0' : '-rotate-90 text-indigo-500 dark:text-indigo-400'}`} />
                                            <span className="mr-1.5 sm:mr-2 shrink-0 opacity-80 flex" style={{ color: colorToHex(project.color) }}><FolderIcon className="h-5 w-5" /></span>
                                            <span className="truncate">{project.name}</span>
                                        </div>
                                    </div>
                                    {visibleColumnWidths.department > 0 && <div style={{ width: visibleColumnWidths.department }} className="border-l border-gray-200 dark:border-gray-800/40" />}
                                    {visibleColumnWidths.author > 0 && <div style={{ width: visibleColumnWidths.author }} className="relative flex items-center justify-center border-l border-gray-200 dark:border-gray-800/40"><button onClick={(e) => { e.stopPropagation(); onAddTaskClick(project.id); }} className="p-2 rounded-xl text-gray-400 hover:bg-gray-100 dark:text-gray-600 dark:hover:bg-gray-800 hover:text-indigo-600 dark:hover:text-indigo-400 opacity-0 group-hover:opacity-100 transition-all active:scale-90"><PlusIcon className="h-5 w-5" /></button></div>}
                                    {visibleColumnWidths.progress > 0 && <div style={{ width: visibleColumnWidths.progress }} className="relative border-l border-gray-200 dark:border-gray-800/60 flex items-center justify-center gap-3"><span className="text-[11px] font-black text-indigo-600/70 dark:text-indigo-400/70 group-hover:opacity-0 transition-opacity tracking-widest">{averageProgress}%</span><div className="absolute inset-0 flex items-center justify-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity"><button onClick={(e) => { e.stopPropagation(); onPrintProject(project); }} title="일정표 인쇄" className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all"><PrinterIcon className="h-4 w-4" /></button><button onClick={(e) => { e.stopPropagation(); onEditProject(project); }} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white transition-all"><PencilIcon className="h-4 w-4" /></button><button onClick={(e) => { e.stopPropagation(); onDeleteProject(project); }} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-red-500 dark:hover:text-red-400 transition-all"><TrashIcon className="h-4 w-4" /></button></div></div>}
                                </div>
                                <div className="relative flex-grow h-full bg-indigo-500/[0.01]">
                                    <ProjectBar project={project} viewStartDate={viewStartDate} dayWidth={pxPerDay} barHeight={uiSettings.projectBarHeight} fontSize={uiSettings.fontSize} />
                                </div>
                            </div>
                            {isExpanded && project.tasks.map(task => {
                                const employee = employeeMap.get(task.employeeId);
                                const department = employee ? departmentMap.get(employee.departmentId) : undefined;
                                const startDate = new Date(task.startDate); const endDate = new Date(task.endDate);
                                const startOffsetDays = getDaysBetween(viewStartDate, startDate) - 1;
                                const durationDays = getDaysBetween(startDate, endDate);
                                const left: number = startOffsetDays * pxPerDay;
                                const width: number = durationDays * pxPerDay - 4;
                                const rightEdgePosition: number = left + width;
                                if (task.progress === 100 && rightEdgePosition < scrollLeft) return null;
                                return (
                                    <div 
                                        className={`flex group border-b border-gray-200/50 dark:border-gray-800/20 last:border-0 hover:bg-gray-50 dark:hover:bg-white/[0.02] transition-colors ${draggedTaskId?.tid === task.id ? 'opacity-30' : ''}`} 
                                        style={{ height: uiSettings.rowHeight }} 
                                        key={task.id}
                                        onDragOver={e => e.preventDefault()}
                                        onDrop={e => {
                                            e.stopPropagation();
                                            const tId = e.dataTransfer.getData('taskId');
                                            const pId = e.dataTransfer.getData('parentProjectId');
                                            if (tId && pId === project.id && tId !== task.id) onReorderTasks(project.id, tId, task.id);
                                        }}
                                    >
                                        <div style={{ width: sidebarWidth, minWidth: sidebarWidth }} className="flex border-r border-gray-200 dark:border-gray-800 sticky left-0 z-10 bg-white/90 dark:bg-gray-900/90 backdrop-blur-md shadow-sm dark:shadow-lg transition-colors">
                                            <div style={{ width: visibleColumnWidths.project }} className="flex items-center px-4 pl-12 sm:pl-14 truncate relative">
                                                {!isMobile && (
                                                    <div 
                                                        draggable 
                                                        onDragStart={(e) => { 
                                                            e.dataTransfer.setData('taskId', task.id); 
                                                            e.dataTransfer.setData('parentProjectId', project.id);
                                                            setDraggedTaskId({pid: project.id, tid: task.id}); 
                                                        }} 
                                                        onDragEnd={() => setDraggedTaskId(null)}
                                                        className="absolute left-4 cursor-move p-1 text-gray-300 hover:text-gray-900 dark:text-gray-700 dark:hover:text-gray-400 transition-colors opacity-0 group-hover:opacity-100"
                                                    >
                                                        <GripVerticalIcon className="h-3.5 w-3.5" />
                                                    </div>
                                                )}
                                                <p className="text-gray-600 dark:text-gray-400 font-bold truncate tracking-tight transition-colors group-hover:text-gray-900 dark:group-hover:text-white cursor-pointer" style={{ fontSize: uiSettings.fontSize }} onClick={() => onEditTask(task, project.id)}>{task.name}</p>
                                            </div>
                                            {visibleColumnWidths.department > 0 && <div style={{ width: visibleColumnWidths.department }} className="flex items-center px-5 border-l border-gray-200 dark:border-gray-800/30 truncate"><p className="text-gray-500 dark:text-gray-600 text-[10px] font-black uppercase tracking-wider truncate">{department?.name}</p></div>}
                                            {visibleColumnWidths.author > 0 && <div style={{ width: visibleColumnWidths.author }} className="flex items-center px-5 border-l border-gray-200 dark:border-gray-800/30 truncate"><p className="text-gray-500 text-[11px] font-bold truncate">{employee?.name}</p></div>}
                                            {visibleColumnWidths.progress > 0 && <div style={{ width: visibleColumnWidths.progress }} className="flex items-center justify-center px-5 border-l border-gray-200 dark:border-gray-800/30"><div className="flex items-center group-hover:hidden"><span className="text-[10px] font-black text-gray-500 dark:text-gray-600 tracking-tighter">{task.progress}%</span></div><div className="hidden items-center gap-2 group-hover:flex"><button onClick={(e) => { e.stopPropagation(); onEditTask(task, project.id); }} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white transition-all"><PencilIcon className="h-4 w-4" /></button><button onClick={(e) => { e.stopPropagation(); onDeleteTask(task, project.id); }} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-red-500 dark:hover:text-red-400 transition-all"><TrashIcon className="h-4 w-4" /></button></div></div>}
                                        </div>
                                        <div className="relative flex-grow h-full">
                                            <TaskBar task={task} viewStartDate={viewStartDate} onProgressChange={(np) => onTaskProgressChange(project.id, task.id, np)} employeeMap={employeeMap} departmentMap={departmentMap} dayWidth={pxPerDay} barHeight={uiSettings.taskBarHeight} fontSize={uiSettings.fontSize} />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )})}
                </div>
            </div>
        </div>
    );
};

const App: FC = () => {
    // State
    const [projects, setProjects] = useState<Project[]>([]);
    const [departments, setDepartments] = useState<Department[]>([]);
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [filter, setFilter] = useState({ departmentId: 'all', employeeId: 'all' });
    const [daysInView, setDaysInView] = useState(MIN_DAYS_IN_VIEW);
    
    // Theme State
    const [isDarkMode, setIsDarkMode] = useState(() => {
        if (typeof window !== 'undefined') {
            const saved = localStorage.getItem('theme');
            if (saved) return saved === 'dark';
            return window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
        return true;
    });

    const toggleDarkMode = () => {
        setIsDarkMode(prev => !prev);
    };

    useEffect(() => {
        if (isDarkMode) {
            document.documentElement.classList.add('dark');
            localStorage.setItem('theme', 'dark');
        } else {
            document.documentElement.classList.remove('dark');
            localStorage.setItem('theme', 'light');
        }
    }, [isDarkMode]);

    // Optimized: Initialize viewStartDate with function to avoid computation on every render, defaulting to 2 days ago
    const [viewStartDate, setViewStartDate] = useState<Date>(() => {
        let saved: string | null = null;
        try { saved = localStorage.getItem(VIEW_MODE_KEY); } catch {}
        const d = new Date();
        d.setHours(0,0,0,0);
        // 주간·월간으로 저장돼 있으면 해당 경계에서 시작
        if (saved === 'week' || saved === 'month') return snapToViewMode(d, saved);
        d.setDate(d.getDate() - 2);
        return d;
    });

    // 플래너 보기 모드 (일간/주간/월간) — 새로고침해도 유지
    const [viewMode, setViewMode] = useState<PlannerViewMode>(() => {
        try {
            const saved = localStorage.getItem(VIEW_MODE_KEY);
            return saved === 'week' || saved === 'month' ? saved : 'day';
        } catch { return 'day'; }
    });
    useEffect(() => { try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch {} }, [viewMode]);
    const handleViewModeChange = (mode: PlannerViewMode) => {
        setViewMode(mode);
        setViewStartDate(cur => mode === 'day' ? cur : snapToViewMode(cur, mode));
    };

    const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>(() => {
        // 접기/펼치기 상태 복원 (새로고침해도 유지)
        try { return JSON.parse(localStorage.getItem(EXPANDED_PROJECTS_KEY) || '{}'); } catch { return {}; }
    });
    const [isLoading, setIsLoading] = useState(true);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    // UI Settings
    const [uiSettings, setUiSettings] = useState<UISettings>(() => {
        const saved = localStorage.getItem(SETTINGS_KEY);
        return saved ? JSON.parse(saved) : DEFAULT_SETTINGS;
    });
    const [columnWidths, setColumnWidths] = useState<typeof DEFAULT_COLUMN_WIDTHS>(() => {
        const saved = localStorage.getItem(GANTT_COLUMN_WIDTHS_KEY);
        return saved ? JSON.parse(saved) : DEFAULT_COLUMN_WIDTHS;
    });

    // Modals
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [activeView, setActiveView] = useState<'gantt' | 'report'>('gantt');
    const [printProject, setPrintProject] = useState<Project | null>(null);
    const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
    const [projectModal, setProjectModal] = useState<{ open: boolean; project: Project | null }>({ open: false, project: null });
    const [taskModal, setTaskModal] = useState<{ open: boolean; task: Task | null; projectId: string | null }>({ open: false, task: null, projectId: null });
    const [confirmModal, setConfirmModal] = useState<{ open: boolean; type: 'project' | 'task'; id: string; subId?: string; title: string; message: string }>({ open: false, type: 'project', id: '', title: '', message: '' });
    
    const [isOnline, setIsOnline] = useState(true);

    // Calculate dynamic number of days based on width
    useEffect(() => {
        const handleResize = () => {
            const isMobile = window.innerWidth < 768;
            const currentColumnWidths = isMobile
                ? { project: Math.max(140, columnWidths.project * 0.7), department: 0, author: 0, progress: 0 }
                : columnWidths;
            // FIXED: Changed 'width' to correctly named accumulator variable 'w'
            const sidebarWidth = (Object.values(currentColumnWidths) as number[]).reduce((sum, w) => sum + w, 0);
            
            // Calculate available width for timeline (Total width - sidebar - padding)
            const availableWidth = window.innerWidth - sidebarWidth - 40; // 40px buffer for padding/margins
            
            // Calculate how many days fit
            const ppd = pxPerDayFor(viewMode, uiSettings.dayWidth);
            const calculatedDays = Math.ceil(availableWidth / ppd) + (viewMode === 'day' ? 5 : viewMode === 'week' ? 14 : 62);
            
            const minDays = viewMode === 'day' ? MIN_DAYS_IN_VIEW : viewMode === 'week' ? 70 : 365;
            setDaysInView(Math.max(minDays, calculatedDays));
        };

        // Initial calculation
        handleResize();

        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [columnWidths, uiSettings.dayWidth, viewMode]);

    // Computed
    const todayString = formatDate(new Date());
    
    const timelineDates = useMemo(() => {
        let count = daysInView;
        if (viewMode === 'week') count = Math.ceil(count / 7) * 7;
        else if (viewMode === 'month') {
            const last = addDays(viewStartDate, count - 1);
            count = getDaysBetween(viewStartDate, new Date(last.getFullYear(), last.getMonth() + 1, 0));
        }
        const dates = [];
        for (let i = 0; i < count; i++) {
            dates.push(addDays(viewStartDate, i));
        }
        return dates;
    }, [viewStartDate, daysInView, viewMode]);

    // Initial Data Load
   const loadData = useCallback(async () => {
        try {
            setErrorMsg(null);
            const [loadedProjects, loadedDepartments, loadedEmployees] = await Promise.all([getProjects(), getDepartments(), getEmployees()]);
            
            // ▼▼▼ [추가] 서버가 안 해줄까봐 화면에서 한번 더 강제로 정렬합니다 (2중 안전장치) ▼▼▼
            loadedProjects.sort((a: any, b: any) => (a.position || 0) - (b.position || 0));
            loadedProjects.forEach((p: any) => {
                if (p.tasks) {
                    p.tasks.sort((a: any, b: any) => (a.position || 0) - (b.position || 0));
                }
            });
            // ▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲

            setProjects(loadedProjects); 
            setDepartments(loadedDepartments); 
            setEmployees(loadedEmployees);

            setExpandedProjects(prev => {
                if (Object.keys(prev).length === 0) {
                    return Object.fromEntries(loadedProjects.map((p: any) => [p.id, true]));
                }
                return prev;
            });
            setIsOnline(true);
        } catch (e: any) {
            console.error("Failed to load data", e);
            const msg = e && e.message ? e.message : (typeof e === 'string' ? e : JSON.stringify(e));
            setErrorMsg(msg || "데이터를 불러오는 중 알 수 없는 오류가 발생했습니다.");
            setIsOnline(false);
        } finally { setIsLoading(false); }
    }, []);

// --- [여기서부터 복사] 실시간 부드러운 갱신 (Soft Refresh) ---
    useEffect(() => {
        // 1. 소켓 연결
        const socket = io();

        // 2. 서버에서 "업데이트해!" 신호가 오면?
        socket.on('server:update', () => {
            console.log('📢 데이터 변경 감지! 부드럽게 데이터를 갱신합니다.');
            
            // ★ 핵심: 페이지 새로고침 없이 데이터만 쏙 다시 가져옵니다!
            loadData(); 
        });

        // 3. 청소 (컴포넌트 꺼질 때 연결 해제)
        return () => { socket.disconnect(); };
    }, [loadData]);
    // --- [여기까지] ---


    // Initial load on mount
    useEffect(() => {
        loadData();
    }, [loadData]);

    // 저장된 파비콘 적용
    useEffect(() => {
        getFavicon().then(r => { if (r.dataUrl) applyFavicon(r.dataUrl); }).catch(e => console.error('파비콘 로드 실패', e));
    }, []);

    const { employeeMap, departmentMap } = useMemo(() => {
        const eMap = new Map(employees.map(e => [e.id, e]));
        const dMap = new Map(departments.map(d => [d.id, d]));
        return { employeeMap: eMap, departmentMap: dMap };
    }, [employees, departments]);

    const filteredProjects = useMemo(() => {
        if (filter.departmentId === 'all' && filter.employeeId === 'all') return projects;
        return projects.map(p => {
             const filteredTasks = p.tasks?.filter(t => {
                 const emp = employeeMap.get(t.employeeId);
                 if (!emp) return filter.departmentId === 'all' && filter.employeeId === 'all';
                 if (filter.departmentId !== 'all' && emp.departmentId !== filter.departmentId) return false;
                 if (filter.employeeId !== 'all' && emp.id !== filter.employeeId) return false;
                 return true;
             }) || [];
             return { ...p, tasks: filteredTasks };
        }).filter(p => p.tasks.length > 0);
    }, [projects, filter, employeeMap]);

    // Effects for saving settings
    useEffect(() => {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(uiSettings));
    }, [uiSettings]);

    useEffect(() => {
        localStorage.setItem(GANTT_COLUMN_WIDTHS_KEY, JSON.stringify(columnWidths));
    }, [columnWidths]);

    // Handlers
    const handleUiSettingsChange = (newSettings: UISettings) => {
        setUiSettings(newSettings);
    };

    const handleProjectSubmit = async (name: string, color: string) => {
        try {
            if (projectModal.project) {
                await updateProject(projectModal.project.id, name, color);
            } else {
                await addProject(name, color);
            }
            if (!isOnline) await loadData();
            setProjectModal({ open: false, project: null });
        } catch (e) { console.error(e); alert('Error saving project'); }
    };

const handleTaskSubmit = async (data: { name: string; employeeId: string; segments: { start: string; end: string }[]; description: string; color: string; priority: number }) => {
        if (!taskModal.projectId) return;
        try {
            // 전체 기간 = 첫 일정 시작 ~ 마지막 일정 종료 (segments는 정렬되어 옴)
            const start = new Date(data.segments[0].start);
            const end = new Date(data.segments[data.segments.length - 1].end);

            if (taskModal.task) {
                await updateTask(taskModal.projectId, taskModal.task.id, {
                    name: data.name,
                    employeeId: data.employeeId,
                    startDate: start,
                    endDate: end,
                    segments: data.segments,
                    priority: data.priority,
                    description: data.description,
                    color: data.color // 색상 정보 전달
                });
            } else {
                await addTask(taskModal.projectId, {
                    name: data.name,
                    employeeId: data.employeeId,
                    startDate: start,
                    endDate: end,
                    segments: data.segments,
                    priority: data.priority,
                    description: data.description,
                    color: data.color // 색상 정보 전달
                });
            }
            if (!isOnline) await loadData();
            setTaskModal({ open: false, task: null, projectId: null });
        } catch (e) { console.error(e); alert('Error saving task'); }
    };


    const handleDelete = async () => {
        try {
            if (confirmModal.type === 'project') {
                await deleteProject(confirmModal.id);
            } else if (confirmModal.type === 'task' && confirmModal.subId) {
                await deleteTask(confirmModal.id, confirmModal.subId);
            }
            if (!isOnline) await loadData();
            setConfirmModal({ ...confirmModal, open: false });
        } catch(e) { console.error(e); alert('Error deleting'); }
    };

    // Data Management Handlers
    const handleAddDepartment = async (name: string) => {
        try { await addDepartment(name); if (!isOnline) await loadData(); } catch(e) { console.error(e); alert('부서 추가 실패'); }
    };
    const handleDeleteDepartment = async (id: string) => {
        if (!window.confirm('부서를 삭제하면 소속된 직원 정보도 영향을 받을 수 있습니다. 계속하시겠습니까?')) return;
        try { await deleteDepartment(id); if (!isOnline) await loadData(); } catch(e) { console.error(e); alert('부서 삭제 실패'); }
    };
    const handleAddEmployee = async (name: string, deptId: string) => {
        try { await addEmployee(name, deptId); if (!isOnline) await loadData(); } catch(e) { console.error(e); alert('직원 추가 실패'); }
    };
    const handleDeleteEmployee = async (id: string) => {
        if (!window.confirm('직원을 삭제하시겠습니까? 담당 중인 태스크는 담당자 없음 상태로 남습니다.')) return;
        try { await deleteEmployee(id); if (!isOnline) await loadData(); } catch(e) { console.error(e); alert('직원 삭제 실패'); }
    };


    const handleProgressChange = async (projectId: string, taskId: string, progress: number) => {
        setProjects(prev => prev.map(p => {
            if (p.id !== projectId) return p;
            return { ...p, tasks: p.tasks.map(t => t.id === taskId ? { ...t, progress } : t) };
        }));
        try {
            await updateTask(projectId, taskId, { progress });
        } catch (e) { console.error(e); loadData(); }
    };

    const toggleProjectExpansion = (pid: string) => {
        setExpandedProjects(prev => {
            const current = prev[pid] ?? true;
            return { ...prev, [pid]: !current };
        });
    };

    // 접기/펼치기 상태 저장
    useEffect(() => {
        localStorage.setItem(EXPANDED_PROJECTS_KEY, JSON.stringify(expandedProjects));
    }, [expandedProjects]);

    const handleReorderProjects = async (draggedId: string, targetId: string) => {
        if (draggedId === targetId) return;
        const draggedIndex = projects.findIndex(p => p.id === draggedId);
        const targetIndex = projects.findIndex(p => p.id === targetId);
        if (draggedIndex === -1 || targetIndex === -1) return;
        
        const newProjects = [...projects];
        const [removed] = newProjects.splice(draggedIndex, 1);
        newProjects.splice(targetIndex, 0, removed);
        
        setProjects(newProjects);
        // 서버에 새 순서 영구 저장
        await updateProjects(newProjects);
    };

    const handleReorderTasks = async (projectId: string, draggedId: string, targetId: string) => {
        const targetProjectIndex = projects.findIndex(p => p.id === projectId);
        if (targetProjectIndex === -1) return;
        
        const project = projects[targetProjectIndex];
        const newTasks = [...project.tasks];
        const draggedIdx = newTasks.findIndex(t => t.id === draggedId);
        const targetIdx = newTasks.findIndex(t => t.id === targetId);
        
        if (draggedIdx === -1 || targetIdx === -1) return;
        
        const [removed] = newTasks.splice(draggedIdx, 1);
        newTasks.splice(targetIdx, 0, removed);
        
        // 상태 업데이트
        const newProjects = [...projects];
        newProjects[targetProjectIndex] = { ...project, tasks: newTasks };
        setProjects(newProjects);
        
        // 서버에 새 순서 영구 저장 (오프라인/온라인 모두 대응)
        await updateTaskPositions(projectId, newTasks);
    };

    const handleOpenSettings = () => {
        if (hasAdminPassword()) {
            setIsAuthModalOpen(true);
        } else {
            setIsSettingsOpen(true);
        }
    };

    if (isLoading) {
        return (
            <div className="bg-gray-100 dark:bg-gray-950 text-gray-900 dark:text-white min-h-screen flex flex-col items-center justify-center font-sans tracking-tight transition-colors">
                {errorMsg ? (
                    <div className="max-w-md w-full bg-white dark:bg-gray-900 p-8 rounded-3xl shadow-2xl border border-red-500/20 flex flex-col items-center text-center gap-6">
                        <div className="w-16 h-16 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center text-red-600 dark:text-red-400">
                             <XMarkIcon className="w-8 h-8" />
                        </div>
                        <div>
                            <h2 className="text-xl font-black mb-2">데이터 로드 실패</h2>
                            <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed font-medium">
                                {errorMsg}
                            </p>
                        </div>
                        <div className="grid grid-cols-2 gap-3 w-full">
                            <button onClick={() => window.location.reload()} className="py-3 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-xl font-bold transition-all">다시 시도</button>
                            <button onClick={() => { setIsLoading(false); setIsSettingsOpen(true); }} className="py-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold transition-all shadow-lg shadow-indigo-500/20">설정 열기</button>
                        </div>
                    </div>
                ) : (
                    <>
                        <div className="w-16 h-16 border-[6px] border-indigo-600 border-t-transparent rounded-full animate-spin mb-6 shadow-[0_0_40px_rgba(79,70,229,0.4)]" />
                        <div className="text-2xl font-black animate-pulse text-indigo-600 dark:text-indigo-300 tracking-tighter uppercase">DAHYUN GANTT IS LOADING...</div>
                    </>
                )}
            </div>
        );
    }

    return (
        <div className="flex flex-col h-screen bg-gray-50 dark:bg-gray-950 text-gray-900 dark:text-gray-200 overflow-hidden font-sans selection:bg-indigo-500/30 transition-colors duration-300">
            <Header 
                departments={departments}
                filter={filter}
                setFilter={setFilter}
                viewStartDate={viewStartDate}
                setViewStartDate={setViewStartDate}
                viewMode={viewMode}
                setViewMode={handleViewModeChange}
                onOpenSettings={handleOpenSettings}
                activeView={activeView}
                setActiveView={setActiveView}
                isOnline={isOnline}
                isDarkMode={isDarkMode}
                toggleDarkMode={toggleDarkMode}
            />
            <main className="flex-grow p-2 sm:p-4 overflow-hidden flex flex-col">
                {activeView === 'gantt' ? (
                <GanttView
                    projects={filteredProjects}
                    timelineDates={timelineDates}
                    viewMode={viewMode}
                    viewStartDate={viewStartDate}
                    todayString={todayString}
                    employeeMap={employeeMap}
                    departmentMap={departmentMap}
                    expandedProjects={expandedProjects}
                    toggleProjectExpansion={toggleProjectExpansion}
                    onAddTaskClick={(pid) => setTaskModal({ open: true, task: null, projectId: pid })}
                    onAddProjectClick={() => setProjectModal({ open: true, project: null })}
                    onTaskProgressChange={handleProgressChange}
                    onEditProject={(p) => setProjectModal({ open: true, project: p })}
                    onDeleteProject={(p) => setConfirmModal({ open: true, type: 'project', id: p.id, title: '프로젝트 삭제', message: `"${p.name}" 프로젝트와 포함된 모든 태스크를 삭제하시겠습니까?` })}
                    onPrintProject={(p) => setPrintProject(projects.find(x => x.id === p.id) || p)}
                    onEditTask={(t, pid) => setTaskModal({ open: true, task: t, projectId: pid })}
                    onDeleteTask={(t, pid) => setConfirmModal({ open: true, type: 'task', id: pid, subId: t.id, title: '태스크 삭제', message: `"${t.name}" 태스크를 삭제하시겠습니까?` })}
                    columnWidths={columnWidths}
                    setColumnWidths={setColumnWidths}
                    onReorderProjects={handleReorderProjects}
                    onReorderTasks={handleReorderTasks}
                    uiSettings={uiSettings}
                />
                ) : (
                <ReportView
                    projects={projects}
                    departments={departments}
                    employees={employees}
                    departmentMap={departmentMap}
                />
                )}
            </main>

            {/* Modals */}
            <PrintPreviewModal project={printProject} onClose={() => setPrintProject(null)} employeeMap={employeeMap} departmentMap={departmentMap} />
            <SettingsModal 
                isOpen={isSettingsOpen} 
                onClose={() => setIsSettingsOpen(false)} 
                settings={uiSettings} 
                setSettings={handleUiSettingsChange}
                departments={departments}
                employees={employees}
                onAddDepartment={handleAddDepartment}
                onDeleteDepartment={handleDeleteDepartment}
                onAddEmployee={handleAddEmployee}
                onDeleteEmployee={handleDeleteEmployee}
            />
            <AuthModal isOpen={isAuthModalOpen} onClose={() => setIsAuthModalOpen(false)} onSuccess={() => setIsSettingsOpen(true)} />
            <ProjectModal isOpen={projectModal.open} onClose={() => setProjectModal({ open: false, project: null })} onSubmit={handleProjectSubmit} project={projectModal.project} />
            <TaskModal 
                isOpen={taskModal.open} 
                onClose={() => setTaskModal({ open: false, task: null, projectId: null })} 
                onSubmit={handleTaskSubmit} 
                employees={employees} 
                departments={departments}
                task={taskModal.task || undefined} 
                project={projects.find(p => p.id === taskModal.projectId) || null} 
            />
            <ConfirmationModal isOpen={confirmModal.open} onClose={() => setConfirmModal({ ...confirmModal, open: false })} onConfirm={handleDelete} title={confirmModal.title} message={confirmModal.message} />
        </div>
    );
};

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(<React.StrictMode><App /></React.StrictMode>);
