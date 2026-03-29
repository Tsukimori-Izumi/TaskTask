/* ============================================================
   app.js — TaskTask Dashboard
   ============================================================ */

/* ── Constants ────────────────────────────────────────────── */
const STATUS_ORDER = ['Not Started', 'Ready', 'In Progress', 'Pending', 'Done'];
const STATUS_LABEL = {
  'Not Started': '未着手',
  'Ready':       '着手可',
  'In Progress': '進行中',
  'Pending':     '保留中',
  'Done':        '完了済',
};
const TAB_LABELS = { kanban: 'Kanban', timeline: 'タイムライン', schedule: '工程表', pert: 'PERT図' };
const PIXELS_PER_DAY = { day: 35, week: 12, month: 3, quarter: 0.8, year: 0.3 };
const BUFFER_DAYS    = { day: 3,  week: 14,  month: 60, quarter: 90, year: 365 };
const MAX_HISTORY    = 64;

/* ── State ────────────────────────────────────────────────── */
let allTasks       = [];
let filterProjects = [];
let filterStatuses = [];
let timelineView   = 'week';
let currentZoom    = 100;

/* ── Undo / Redo ──────────────────────────────────────────── */
const history   = [];
const redoStack = [];

function pushState() {
  const snap = JSON.stringify(allTasks);
  if (history.length > 0 && history.at(-1) === snap) return;
  history.push(snap);
  if (history.length > MAX_HISTORY) history.shift();
  redoStack.length = 0;
  _updateUndoButtons();
}

function undo() {
  if (history.length < 2) return;
  redoStack.push(history.pop());
  allTasks = JSON.parse(history.at(-1));
  renderApp(false);
  showToast('元に戻しました');
  _updateUndoButtons();
}

function redo() {
  if (!redoStack.length) return;
  const next = redoStack.pop();
  history.push(next);
  allTasks = JSON.parse(next);
  renderApp(false);
  showToast('やり直しました');
  _updateUndoButtons();
}

function _updateUndoButtons() {
  document.getElementById('undo-btn').disabled = history.length < 2;
  document.getElementById('redo-btn').disabled = !redoStack.length;
}

/* ── Data ─────────────────────────────────────────────────── */
async function fetchData() {
  try {
    const saved = localStorage.getItem('TaskTask_Data');
    if (saved) {
      allTasks = JSON.parse(saved);
      showToast('前回のデータを復元しました');
    } else {
      const res = await fetch('./TaskDatabase.json?' + Date.now());
      allTasks = await res.json();
    }
    // Migrate predecessor field to Array
    allTasks.forEach(t => {
      if (!Array.isArray(t.predecessor))
        t.predecessor = t.predecessor ? [Number(t.predecessor)] : [];
    });
    const projects = [...new Set(allTasks.map(t => t.project))];
    filterProjects = [...projects];
    filterStatuses = [...STATUS_ORDER];
    history.push(JSON.stringify(allTasks));
    initFilters(projects);
    _populateStatusSelect();
    renderApp(false);
  } catch (err) {
    console.error('fetchData error:', err);
    showToast('データの読み込みに失敗しました');
  }
}

async function exportJSON() {
  const jsonStr = JSON.stringify(allTasks, null, 2);
  try {
    if (window.showSaveFilePicker) {
      const handle   = await window.showSaveFilePicker({
        suggestedName: 'TaskDatabase.json',
        types: [{ description: 'JSON Files', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonStr);
      await writable.close();
    } else {
      const a = Object.assign(document.createElement('a'), {
        href:     URL.createObjectURL(new Blob([jsonStr], { type: 'application/json' })),
        download: 'TaskDatabase_Export.json',
      });
      a.click();
      URL.revokeObjectURL(a.href);
    }
    showToast('JSONを書き出しました');
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); showToast('書き出しに失敗しました'); }
  }
}

async function exportMarkdown() {
  const dateStr = new Date().toLocaleDateString() + ' ' + new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(allTasks)));
  const fullSha = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  
  let md = `# タスク管理レポート\n> 出力日時: ${dateStr}\n> タスクデータSHA-1: \`${fullSha.slice(0, 8)}\`\n\n`;

  md += `## 📊 プロジェクトサマリー\n`;
  md += `- **総タスク数**: ${allTasks.length}\n`;
  STATUS_ORDER.forEach(s => {
    md += `- **${STATUS_LABEL[s]}**: ${allTasks.filter(t => t.status === s).length}\n`;
  });
  md += `\n`;

  const projects = [...new Set(allTasks.map(t => t.project))];

  // ========== Mermaid Timeline (Gantt) ==========
  md += `## 🕒 タイムライン (Mermaid Gantt)\n\n`;
  md += `\`\`\`mermaid\n`;
  md += `gantt\n`;
  md += `    title プロジェクトスケジュール\n`;
  md += `    dateFormat  YYYY-MM-DD\n`;
  md += `    axisFormat  %m/%d\n\n`;
  projects.forEach(p => {
    md += `    section ${p}\n`;
    allTasks.filter(t => t.project === p).forEach(t => {
      const s = t.planned_start || t.actual_start;
      const e = t.planned_end   || t.actual_end;
      if (!s || !e) return;
      let mod = '';
      if (t.status === 'Done') mod = 'done, ';
      else if (t.status === 'In Progress') mod = 'active, ';
      const safeName = t.task.replace(/:/g, '：');
      md += `    ${safeName} :${mod}id_${t.id}, ${s}, ${e}\n`;
    });
    md += `\n`;
  });
  md += `\`\`\`\n\n`;

  // ========== Mermaid PERT (Flowchart) ==========
  md += `## 🕸️ PERT図 (Mermaid Flowchart)\n\n`;
  md += `\`\`\`mermaid\n`;
  md += `flowchart LR\n`;
  allTasks.forEach(t => {
    const safeName = t.task.replace(/["]/g, "'");
    const shape = t.status === 'Done' ? `([${safeName}])` : `[${safeName}]`;
    md += `    T${t.id}${shape}\n`;
    if (t.status === 'Done') {
      md += `    style T${t.id} fill:#ecfdf5,stroke:#059669,stroke-width:2px,color:#059669\n`;
    }
  });
  md += `\n`;
  allTasks.forEach(t => {
    const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
    preds.forEach(pid => {
      md += `    T${pid} --> T${t.id}\n`;
    });
  });
  md += `\`\`\`\n\n`;

  // ========== Task Lists by Project ==========
  projects.forEach(p => {
    md += `## 📁 プロジェクト詳細: ${p}\n\n`;
    const pTasks = allTasks.filter(t => t.project === p);
    if (!pTasks.length) { md += `*(タスクなし)*\n\n`; return; }

    pTasks.forEach(t => {
      const mark  = t.status === 'Done' ? 'x' : ' ';
      const start = t.planned_start || '未定';
      const end   = t.planned_end   || '未定';
      const acts  = t.actual_start  ? ` (実績: ${t.actual_start}〜${t.actual_end || '進行中'})` : '';
      md += `- [${mark}] **${t.task}** \`#0${t.id}\`\n`;
      md += `  - **進捗**: ${STATUS_LABEL[t.status]}\n`;
      md += `  - **期間**: ${start} 〜 ${end}${acts}\n`;
      if (t.predecessor && t.predecessor.length) {
         md += `  - **先行タスク**: ${t.predecessor.map(pid=>'#0'+pid).join(', ')}\n`;
      }
      if (t.memo && t.memo.trim()) {
         md += `  - **メモ**:\n${t.memo.trim().split('\\n').map(l => `    > ${l}`).join('\\n')}\n`;
      }
    });
    md += `\n`;
  });



  try {
    if (window.showSaveFilePicker) {
      const handle = await window.showSaveFilePicker({
        suggestedName: 'TaskReport.md',
        types: [{ description: 'Markdown Files', accept: { 'text/markdown': ['.md'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(md);
      await writable.close();
    } else {
      const a = Object.assign(document.createElement('a'), {
        href: URL.createObjectURL(new Blob([md], { type: 'text/markdown' })),
        download: 'TaskReport.md',
      });
      a.click();
      URL.revokeObjectURL(a.href);
    }
    showToast('MDレポートを出力しました');
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); showToast('出力に失敗しました'); }
  }
}

async function exportPDF() {
  const dateStr = new Date().toLocaleDateString() + ' ' + new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(allTasks)));
  const fullSha = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');

  let html = `<!DOCTYPE html><html><head>
    <meta charset="utf-8">
    <title>タスク管理レポート - ${dateStr}</title>
    <style>
      body { font-family: 'Inter', sans-serif; color: #333; line-height: 1.6; padding: 2rem; max-width: 1000px; margin: 0 auto; }
      h1, h2, h3 { border-bottom: 2px solid #eee; padding-bottom: 0.5rem; margin-top: 2rem; color: #1e3a8a; }
      ul { list-style: none; padding-left: 0; }
      li { margin-bottom: 0.5rem; }
      .summary-box { background: #f8fafc; padding: 1rem; border-radius: 8px; border: 1px solid #e2e8f0; }
      .project-section { margin-bottom: 3rem; }
      .task-card { background: white; border: 1px solid #e2e8f0; padding: 1rem; border-radius: 8px; margin-bottom: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.02); }
      .task-card.done { border-left: 4px solid #10b981; }
      .task-card.active { border-left: 4px solid #3b82f6; }
      .task-title { font-weight: bold; font-size: 1.1rem; color: #1e293b; margin-bottom: 0.5rem; }
      .meta-grid { display: grid; grid-template-columns: 100px 1fr; gap: 0.5rem; font-size: 0.9rem; color: #64748b; }
      .memo-box { background: #f1f5f9; padding: 0.75rem; border-radius: 4px; margin-top: 0.5rem; font-size: 0.9rem; color: #334155; white-space: pre-wrap; }
      .mermaid { margin: 2rem 0; text-align: center; }
      @media print {
        @page { size: A4 portrait; margin: 10mm; }
        body { padding: 0; }
        .page-break { page-break-before: always; }
        .task-card { page-break-inside: avoid; }
        .mermaid { page-break-inside: avoid; }
      }
    </style>
  </head><body>
    <h1>タスク管理レポート</h1>
    <p style="color: #475569;">
      <strong>出力日時:</strong> ${dateStr} <br>
      <strong>SHA-1:</strong> <code>${fullSha.slice(0, 8)}</code>
    </p>
    
    <h2>📊 プロジェクトサマリー</h2>
    <div class="summary-box">
      <div><strong>総タスク数:</strong> ${allTasks.length}</div>
  `;
  STATUS_ORDER.forEach(s => {
    html += `<div><strong>${STATUS_LABEL[s]}:</strong> ${allTasks.filter(t => t.status === s).length}</div>`;
  });
  html += `</div>`;

  const projects = [...new Set(allTasks.map(t => t.project))];

  // Mermaid Gantt
  html += `<h2>🕒 タイムライン (Mermaid Gantt)</h2><div class="mermaid">`;
  html += `gantt\n    title プロジェクトスケジュール\n    dateFormat  YYYY-MM-DD\n    axisFormat  %m/%d\n`;
  projects.forEach(p => {
    html += `    section ${p}\n`;
    allTasks.filter(t => t.project === p).forEach(t => {
      const s = t.planned_start || t.actual_start;
      const e = t.planned_end   || t.actual_end;
      if (!s || !e) return;
      let mod = '';
      if (t.status === 'Done') mod = 'done, ';
      else if (t.status === 'In Progress') mod = 'active, ';
      html += `    ${t.task.replace(/:/g, '：')} :${mod}id_${t.id}, ${s}, ${e}\n`;
    });
  });
  html += `</div>`;

  // Mermaid PERT
  html += `<h2 class="page-break">🕸️ PERT図 (Mermaid Flowchart)</h2><div class="mermaid">`;
  html += `flowchart LR\n`;
  allTasks.forEach(t => {
    const shape = t.status === 'Done' ? `([${t.task.replace(/["]/g, "'")}])` : `[${t.task.replace(/["]/g, "'")}]`;
    html += `    T${t.id}${shape}\n`;
    if (t.status === 'Done') html += `    style T${t.id} fill:#ecfdf5,stroke:#059669,stroke-width:2px,color:#059669\n`;
  });
  allTasks.forEach(t => {
    const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
    preds.forEach(pid => html += `    T${pid} --> T${t.id}\n`);
  });
  html += `</div>`;

  // Tasks
  html += `<h2 class="page-break">📁 プロジェクト詳細</h2>`;
  projects.forEach(p => {
    html += `<div class="project-section"><h3>${p}</h3>`;
    const pTasks = allTasks.filter(t => t.project === p);
    if (!pTasks.length) { html += `*(タスクなし)*</div>`; return; }

    pTasks.forEach(t => {
      const mark = t.status === 'Done' ? '☑' : (t.status === 'In Progress' ? '▶' : '☐');
      let statusClass = 'task-card';
      if (t.status === 'Done') statusClass += ' done';
      else if (t.status === 'In Progress') statusClass += ' active';
      
      const start = t.planned_start || '未定';
      const end   = t.planned_end   || '未定';
      const acts  = t.actual_start  ? ` (実績: ${t.actual_start}〜${t.actual_end || '進行中'})` : '';
      const preds = (t.predecessor && t.predecessor.length) ? t.predecessor.map(pid=>'#0'+pid).join(', ') : 'なし';
      
      html += `<div class="${statusClass}">`;
      html += `<div class="task-title">${mark} ${t.task} <code>#0${t.id}</code></div>`;
      html += `<div class="meta-grid">`;
      html += `  <div><strong>進捗</strong></div><div>${STATUS_LABEL[t.status]}</div>`;
      html += `  <div><strong>期間</strong></div><div>${start} 〜 ${end}${acts}</div>`;
      html += `  <div><strong>先行タスク</strong></div><div>${preds}</div>`;
      html += `</div>`;
      if (t.memo && t.memo.trim()) {
        html += `<div class="memo-box"><strong>メモ:</strong><br>${t.memo.trim()}</div>`;
      }
      html += `</div>`;
    });
    html += `</div>`;
  });

  html += `
    <script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>
    <script>
      mermaid.initialize({ startOnLoad: true, theme: 'default' });
      window.onload = () => {
        setTimeout(window.print, 1500);
      };
    </script>
  </body></html>`;

  const win = window.open('', '_blank');
  win.document.open();
  win.document.write(html);
  win.document.close();
  showToast('PDF生成用ウィンドウを開きました');
}

function importJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      allTasks = JSON.parse(ev.target.result);
      const projects = [...new Set(allTasks.map(t => t.project))];
      filterProjects = [...projects];
      filterStatuses = [...STATUS_ORDER];
      initFilters(projects);
      _populateStatusSelect();
      renderApp();
      showToast('JSONを読み込みました');
    } catch { showToast('JSONの解析に失敗しました'); }
  };
  reader.readAsText(file);
  e.target.value = '';
}

/* ── Filters ──────────────────────────────────────────────── */
function initFilters(projects) {
  document.getElementById('project-filters').innerHTML = projects.map(p =>
    `<label class="filter-item"><input type="checkbox" checked onchange="toggleFilter('project','${p}')">${p}</label>`
  ).join('');
  document.getElementById('status-filters').innerHTML = STATUS_ORDER.map(s =>
    `<label class="filter-item"><input type="checkbox" checked onchange="toggleFilter('status','${s}')">${STATUS_LABEL[s]}</label>`
  ).join('');
}

function toggleFilter(type, val) {
  if (type === 'project') {
    filterProjects = filterProjects.includes(val)
      ? filterProjects.filter(p => p !== val) : [...filterProjects, val];
  } else {
    filterStatuses = filterStatuses.includes(val)
      ? filterStatuses.filter(s => s !== val) : [...filterStatuses, val];
  }
  renderApp(false);
}

/* ── Zoom ─────────────────────────────────────────────────── */
function changeZoom(delta) {
  currentZoom = Math.max(70, Math.min(220, currentZoom + delta));
  localStorage.setItem('TaskTask_Zoom', currentZoom);
  renderApp(false);
}

function _applyZoom() {
  document.querySelectorAll('.tab-pane').forEach(pane => {
    if (pane.id === 'pert') return; // PERT handles its own responsive scaled zoom
    pane.style.zoom = `${currentZoom}%`;
  });
}

function _initZoom() {
  const saved = localStorage.getItem('TaskTask_Zoom');
  if (saved) currentZoom = parseInt(saved);
  _applyZoom();
}

/* ── Hash Display ─────────────────────────────────────────── */
async function _updateHash() {
  const el = document.getElementById('json-hash');
  if (!el) return;
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(allTasks)));
  el.innerText = 'SHA-1: ' + Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 6);
}

/* ── Core Render ──────────────────────────────────────────── */
function renderApp(shouldPush = true) {
  if (shouldPush) pushState();
  localStorage.setItem('TaskTask_Data', JSON.stringify(allTasks));
  _initZoom();
  _updateHash();
  const tasks = allTasks.filter(t =>
    filterProjects.includes(t.project) && filterStatuses.includes(t.status)
  );
  renderStats(tasks);
  renderKanban(tasks);
  renderScheduleTable(tasks);
  renderTimeline(tasks);
  renderPERT(tasks);
}

/* ── Stats Bar ────────────────────────────────────────────── */
function renderStats() {
  const counts = { Total: allTasks.length };
  STATUS_ORDER.forEach(s => counts[s] = 0);
  allTasks.forEach(t => { if (counts[t.status] !== undefined) counts[t.status]++; });

  document.getElementById('stats-summary').innerHTML =
    `<div class="stat-box"><span class="stat-label">タスク数</span><span class="stat-num">${counts.Total}</span></div>` +
    STATUS_ORDER.map(s => {
      const cls = s === 'Done' ? 'status-done-text' : '';
      return `<div class="stat-box"><span class="stat-label ${cls}">${STATUS_LABEL[s]}</span><span class="stat-num ${cls}">${counts[s]}</span></div>`;
    }).join('');
}

/* ── Task Management ──────────────────────────────────────── */
function resetAllTasks() {
  if (!confirm('すべてのタスクを削除して最初からやり直しますか？\n（「戻る」ボタンで取り消せます）')) return;
  allTasks = [];
  filterProjects = [];
  initFilters([]);
  showToast('すべてのタスクを削除しました');
  renderApp(true);
}

function addNewTask() {
  const nextId  = allTasks.length ? Math.max(...allTasks.map(t => t.id)) + 1 : 1;
  const project = filterProjects.length === 1 ? filterProjects[0] : (allTasks[0]?.project || 'New Project');
  const today   = new Date();
  const tmr     = new Date(today); tmr.setDate(tmr.getDate() + 1);
  const fmt     = d => d.toISOString().split('T')[0];

  allTasks.push({
    id: nextId, project, task: '新しいタスク', status: 'Not Started',
    predecessor: [], planned_start: fmt(today), planned_end: fmt(tmr),
    actual_start: null, actual_end: null, memo: '',
  });
  showToast('タスクを追加しました');
  renderApp(true);
  openPanel(nextId);
}

/* ── Kanban Board ─────────────────────────────────────────── */
function renderKanban(tasks) {
  const board = document.getElementById('kanban-board');
  if (!board) return;
  board.innerHTML = '';

  STATUS_ORDER.forEach(st => {
    const isDone = st === 'Done';
    const col    = document.createElement('div');
    col.className = 'kanban-col';
    col.innerHTML = `<div class="col-title ${isDone ? 'status-done-text' : ''}">${STATUS_LABEL[st]}</div>`;

    col.addEventListener('dragover',  e => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', e => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', e => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const taskId = e.dataTransfer.getData('taskId');
      const taskIndex = allTasks.findIndex(t => t.id == taskId);
      
      if (taskIndex !== -1) {
        const task = allTasks[taskIndex];
        const prevStatus = task.status;
        task.status = st;
        
        // Remove from current position and append to end
        allTasks.splice(taskIndex, 1);
        allTasks.push(task);
        
        if (prevStatus !== st) {
          showToast(`${task.task} → ${STATUS_LABEL[st]}`);
        }
        renderApp();
      }
    });

    tasks.filter(t => t.status === st).forEach(t => {
      const card       = document.createElement('div');
      card.className   = 'card';
      card.draggable   = true;
      card.innerHTML   = `
        <div class="card-project">${t.project}</div>
        <div class="card-title ${isDone ? 'status-done-text' : ''}">${t.task}</div>
        ${t.memo && t.memo.trim() ? `<div class="card-memo">${t.memo.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</div>` : ''}
        <div class="card-meta">
          <span>#0${t.id}</span>
          <span class="card-status">${STATUS_LABEL[t.status]}</span>
        </div>`;
      card.addEventListener('dragstart', e => { e.dataTransfer.setData('taskId', t.id); setTimeout(() => card.style.opacity = '0.4', 0); });
      card.addEventListener('dragend',   () =>   card.style.opacity = '1');
      card.addEventListener('dblclick',  () =>   openPanel(t.id));
      col.appendChild(card);
    });
    board.appendChild(col);
  });
}

/* ── Schedule Table ───────────────────────────────────────── */
function renderScheduleTable(tasks) {
  const body = document.getElementById('schedule-body');
  if (!body) return;
  body.innerHTML = tasks.map(t => {
    const preds   = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
    const predStr = preds.map(p => '#0' + p).join(', ') || '－';
    const doneCls = t.status === 'Done' ? 'status-done-text' : '';
    return `<tr ondblclick="openPanel(${t.id})">
      <td>#0${t.id}</td>
      <td>${t.project}</td>
      <td style="font-weight:800" class="${doneCls}">${t.task}</td>
      <td>${predStr}</td>
      <td>${t.planned_start || '－'}</td>
      <td>${t.planned_end   || '－'}</td>
      <td>${t.actual_start  || '－'}</td>
      <td>${t.actual_end    || '－'}</td>
      <td><span class="status-badge ${t.status === 'Done' ? 'status-done-badge' : ''}">${STATUS_LABEL[t.status]}</span></td>
    </tr>`;
  }).join('');
}

/* ── Timeline (Gantt) ─────────────────────────────────────── */
function renderTimeline(tasks) {
  const wrapper = document.getElementById('gantt-wrapper');
  if (!wrapper) return;

  const now   = new Date();
  const range = _getTimelineRange(tasks);
  const span  = range.max - range.min;

  const toPct = dateStr => {
    if (!dateStr) return null;
    return Math.max(0, Math.min(100, ((new Date(dateStr) - range.min) / span) * 100));
  };
  const todayPct  = ((now - range.min) / span) * 100;
  const showToday = todayPct >= 0 && todayPct <= 100;

  const { headerHtml, gridHtml } = _buildTimelineHeader(range, span);

  const ppd      = PIXELS_PER_DAY[timelineView];
  const minWidth = Math.max(800, Math.ceil((span / 86400000) * ppd));

  const labelsHtml = tasks.map(t =>
    `<div class="gantt-label ${t.status === 'Done' ? 'status-done-text' : ''}" ondblclick="openPanel(${t.id})">${t.task}</div>`
  ).join('');

  const rowsHtml = tasks.map(t => {
    const pL = toPct(t.planned_start);
    const pR = toPct(t.planned_end);
    const aL = toPct(t.actual_start);
    const aR = toPct(t.actual_end);
    const aInProgress = t.actual_start && !t.actual_end;
    const aTodayPct   = Math.max(0, Math.min(100, todayPct));

    const plannedBar = (pL !== null && pR !== null)
      ? `<div class="bar-planned" id="p-bar-${t.id}" style="left:${pL}%;width:${Math.max(0.5, pR - pL)}%">
           <div class="handle handle-left"  onmousedown="initDragDate(event,${t.id},'planned_start')"></div>
           <div class="handle handle-right" onmousedown="initDragDate(event,${t.id},'planned_end')"></div>
         </div>` : '';

    const actualBar = aL !== null ? (() => {
      const w = aInProgress ? Math.max(0.5, aTodayPct - aL) : (aR !== null ? Math.max(0.5, aR - aL) : 0);
      const rh = (!aInProgress && aR !== null)
        ? `<div class="handle handle-right" onmousedown="initDragDate(event,${t.id},'actual_end')"></div>` : '';
      return `<div class="bar-actual ${aInProgress ? 'bar-in-progress' : ''}" id="a-bar-${t.id}" style="left:${aL}%;width:${w}%">
               <div class="handle handle-left" onmousedown="initDragDate(event,${t.id},'actual_start')"></div>
               ${rh}
             </div>`;
    })() : '';

    // Memo bubble: placed to the right of the rightmost bar
    let rightPos = pR;
    if (aR !== null) rightPos = Math.max(rightPos ?? 0, aR);
    if (!aR && aInProgress) rightPos = Math.max(rightPos ?? 0, aTodayPct);
    const memoHtml = (t.memo && t.memo.trim() && rightPos !== null)
      ? `<div class="timeline-memo" style="left:calc(${rightPos}% + 16px)"><div class="memo-content">${t.memo.replace(/</g, '&lt;')}</div></div>`
      : '';

    return `<div class="gantt-row-bars" id="tl-${t.id}" onclick="selectTimeline(this)" style="position:relative;z-index:1">${plannedBar}${actualBar}${memoHtml}</div>`;
  }).join('');

  const todayHtml = showToday
    ? `<div class="today-line" style="left:${todayPct}%;z-index:30"><span class="today-label">TODAY</span></div>` : '';

  wrapper.innerHTML = `
    <div class="gantt-labels">
      <div class="gantt-label-header">タスク名</div>
      ${labelsHtml}
    </div>
    <div class="gantt-bars-scroll">
      <div class="gantt-bars-inner" style="min-width:${minWidth}px">
        ${gridHtml}${headerHtml}${todayHtml}${rowsHtml}
      </div>
    </div>`;

  tasks.forEach(t => {
    document.getElementById(`tl-${t.id}`)?.addEventListener('dblclick', () => openPanel(t.id));
  });
}

function _getTimelineRange(tasks) {
  const dates = [];
  tasks.forEach(t =>
    ['planned_start', 'planned_end', 'actual_start', 'actual_end'].forEach(f => {
      if (t[f]) dates.push(new Date(t[f]));
    })
  );
  dates.push(new Date());
  if (!dates.length) {
    const n = new Date();
    return { min: n, max: new Date(n.getTime() + 60 * 864e5) };
  }
  const buf = BUFFER_DAYS[timelineView] ?? 14;
  const min = new Date(Math.min(...dates)); min.setDate(min.getDate() - buf);
  const max = new Date(Math.max(...dates)); max.setDate(max.getDate() + buf);
  return { min, max };
}

function _getISOWeek(d) {
  const date = new Date(d); date.setHours(0,0,0,0);
  date.setDate(date.getDate() + 3 - (date.getDay() + 6) % 7);
  const w1 = new Date(date.getFullYear(), 0, 4);
  return 1 + Math.round(((date - w1) / 864e5 - 3 + (w1.getDay() + 6) % 7) / 7);
}

function _buildTimelineHeader(range, span) {
  const dayItems = [], cwItems = [], monthItems = [], quarterItems = [], yearItems = [];
  let cur = new Date(range.min); cur.setHours(0,0,0,0);
  let [cYear, cMonth, cQuarter, cCW] = [cur.getFullYear(), cur.getMonth(), Math.floor(cur.getMonth()/3)+1, _getISOWeek(cur)];
  let [yearStart, monthStart, quarterStart, cwStart] = [cur, cur, cur, cur].map(d => d.getTime());

  while (cur <= range.max) {
    const t    = cur.getTime();
    const next = new Date(cur); next.setDate(next.getDate() + 1);

    if (timelineView === 'day' || timelineView === 'week')
      dayItems.push({ label: cur.getDate(), start: t, end: next.getTime() });

    if (next.getFullYear() !== cYear || next > range.max) {
      yearItems.push({ label: cYear + '年', start: yearStart, end: next.getTime() });
      cYear = next.getFullYear(); yearStart = next.getTime();
    }
    const nQ = Math.floor(next.getMonth()/3)+1;
    if (nQ !== cQuarter || next.getFullYear() !== new Date(quarterStart).getFullYear() || next > range.max) {
      quarterItems.push({ label: 'Q' + cQuarter, start: quarterStart, end: next.getTime() });
      cQuarter = Math.floor(next.getMonth()/3)+1; quarterStart = next.getTime();
    }
    if (next.getMonth() !== cMonth || next.getFullYear() !== new Date(monthStart).getFullYear() || next > range.max) {
      monthItems.push({ label: (cMonth+1) + '月', start: monthStart, end: next.getTime() });
      cMonth = next.getMonth(); monthStart = next.getTime();
    }
    if (next.getDay() === 1 || next > range.max) {
      cwItems.push({ label: 'CW' + cCW, start: cwStart, end: next.getTime() });
      cCW = _getISOWeek(next); cwStart = next.getTime();
    }
    cur = next;
  }

  const layerMap = {
    day:     [{ items: yearItems, cls: 'gh-year' }, { items: monthItems, cls: 'gh-month' }, { items: cwItems, cls: 'gh-cw' }, { items: dayItems, cls: 'gh-day' }],
    week:    [{ items: yearItems, cls: 'gh-year' }, { items: monthItems, cls: 'gh-month' }, { items: cwItems, cls: 'gh-cw' }],
    month:   [{ items: yearItems, cls: 'gh-year' }, { items: monthItems, cls: 'gh-month' }],
    quarter: [{ items: yearItems, cls: 'gh-year' }, { items: quarterItems, cls: 'gh-quarter' }],
    year:    [{ items: yearItems, cls: 'gh-year' }],
  };
  const layers     = layerMap[timelineView] ?? [];
  const layerH     = layers.length ? 80 / layers.length : 80;
  const rMin       = range.min.getTime();

  const headerHtml = `<div class="gantt-header-bars" style="height:80px">` +
    layers.map((layer, i) => {
      const cells = layer.items.map(item => {
        const pL = Math.max(0, ((item.start - rMin) / span) * 100);
        const w  = Math.min(100, ((item.end - rMin) / span) * 100) - pL;
        return w > 0 ? `<div class="gh-cell" style="left:${pL}%;width:${w}%">${item.label}</div>` : '';
      }).join('');
      return `<div class="gh-layer ${layer.cls}" style="top:${i * layerH}px;height:${layerH}px;line-height:${layerH}px">${cells}</div>`;
    }).join('') + `</div>`;

  const gridItems = { day: dayItems, week: cwItems, month: monthItems, quarter: quarterItems, year: yearItems }[timelineView] ?? [];
  const gridHtml  = `<div class="gantt-grid-bg" style="z-index:0">` +
    gridItems.map(item => {
      const pL = Math.max(0, ((item.start - rMin) / span) * 100);
      return `<div class="gg-line" style="left:${pL}%"></div>`;
    }).join('') + `</div>`;

  return { headerHtml, gridHtml };
}

function selectTimeline(el) {
  document.querySelectorAll('.gantt-row-bars').forEach(v => v.classList.remove('selected'));
  el.classList.add('selected');
}

/* ── PERT Chart ───────────────────────────────────────────── */
function renderPERT(tasks) {
  const canvas = document.getElementById('pert-canvas');
  if (!canvas) return;

  // Topological rank
  const ranks = {};
  const getRank = (tid, visited = new Set()) => {
    if (ranks[tid] !== undefined) return ranks[tid];
    if (visited.has(tid)) return 0;
    visited.add(tid);
    const t = allTasks.find(x => x.id == tid);
    if (!t?.predecessor?.length) return (ranks[tid] = 0);
    return (ranks[tid] = Math.max(...t.predecessor.map(p => getRank(p, new Set(visited)))) + 1);
  };
  tasks.forEach(t => getRank(t.id));

  const rankGroups = {};
  tasks.forEach(t => {
    const r = ranks[t.id] ?? 0;
    (rankGroups[r] ??= []).push(t.id);
  });

  const nodeW = 170, nodeH = 64, gapX = 270, gapY = 130, padX = 50, padY = 70;
  const maxRank = Math.max(0, ...Object.keys(rankGroups).map(Number));
  const maxRows = Math.max(1, ...Object.values(rankGroups).map(g => g.length));
  const svgW    = padX + (maxRank + 1) * gapX + nodeW + padX;
  const svgH    = padY + maxRows * gapY + padY;

  const positions  = {};
  const linesArr   = [];
  const nodesArr   = [];

  Object.keys(rankGroups).sort((a, b) => a - b).forEach(r => {
    rankGroups[r].forEach((tid, i) => {
      const x = padX + Number(r) * gapX;
      const y = padY + i * gapY;
      positions[tid] = { x, y };

      const t     = allTasks.find(x => x.id == tid);
      const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);

      preds.forEach(pid => {
        if (!positions[pid]) return;
        const { x: px, y: py } = positions[pid];
        const x1 = px + nodeW, y1 = py + nodeH / 2;
        const x2 = x,          y2 = y  + nodeH / 2;
        const stroke = `stroke="#ff6f61" stroke-width="2" marker-end="url(#arrow)"`;
        if (Math.abs(y1 - y2) < 2) {
          linesArr.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${stroke}/>`);
        } else {
          const dx   = Math.max(20, (x2 - x1) * 0.4);
          const path = `M ${x1} ${y1} C ${x1+dx} ${y1}, ${x2-dx} ${y2}, ${x2} ${y2}`;
          linesArr.push(`<path d="${path}" fill="none" ${stroke}/>`);
        }
      });

      const label       = t.task.length > 14 ? t.task.slice(0, 13) + '…' : t.task;
      const isDone      = t.status === 'Done';
      const borderColor = isDone ? '#059669' : 'var(--primary)';
      const fillColor   = isDone ? '#ecfdf5' : 'white';
      const textColor   = isDone ? '#059669' : '#1e3a8a';
      const subColor    = isDone ? '#059669' : '#64748b';

      nodesArr.push(`
        <g class="pert-node" data-id="${t.id}" style="cursor:pointer"
           onmousedown="startPertDrag(event,${t.id})"
           onmouseup="endPertDrag(event,${t.id})">
          <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="10"
                fill="${fillColor}" stroke="${borderColor}" stroke-width="2.5"/>
          <text x="${x + nodeW/2}" y="${y + 25}" text-anchor="middle"
                font-size="14" font-weight="900" font-family="Inter,sans-serif" fill="${textColor}">${label}</text>
          <text x="${x + nodeW/2}" y="${y + 47}" text-anchor="middle"
                font-size="11" font-family="Inter,sans-serif" fill="${subColor}">${STATUS_LABEL[t.status]}</text>
        </g>`);
    });
  });

  const scaleFactor = currentZoom / 100;
  const targetMaxWidth = svgW * scaleFactor;

  canvas.innerHTML = `
    <svg width="${currentZoom}%" viewBox="0 0 ${svgW} ${svgH}" xmlns="http://www.w3.org/2000/svg" 
         style="max-width:${targetMaxWidth}px; height:auto; display:block; margin:0 auto">
      <defs>
        <marker id="arrow" markerWidth="9" markerHeight="7" refX="8" refY="3.5" orient="auto">
          <polygon points="0 0,9 3.5,0 7" fill="#ff6f61"/>
        </marker>
      </defs>
      ${linesArr.join('\n')}
      ${nodesArr.join('\n')}
    </svg>`;

  canvas.querySelectorAll('.pert-node').forEach(g =>
    g.addEventListener('dblclick', () => openPanel(Number(g.dataset.id)))
  );
}

/* ── PERT Drag (dependency linking) ──────────────────────── */
let _pertDragSrc = null;

window.startPertDrag = (e, id) => { if (e.button === 0) _pertDragSrc = id; };
document.addEventListener('mouseup', () => setTimeout(() => _pertDragSrc = null, 0));

window.endPertDrag = (e, targetId) => {
  if (!_pertDragSrc || _pertDragSrc === targetId) return;
  const target = allTasks.find(x => x.id == targetId);
  if (!target) return;
  if (!Array.isArray(target.predecessor)) target.predecessor = [];
  if (target.predecessor.includes(_pertDragSrc)) return;

  const hasCycle = (curr, goal) => {
    if (curr === goal) return true;
    const task = allTasks.find(x => x.id == curr);
    const ps   = Array.isArray(task?.predecessor) ? task.predecessor : [];
    return ps.some(p => hasCycle(p, goal));
  };
  if (hasCycle(_pertDragSrc, targetId)) {
    showToast('循環依存になるため設定できません'); _pertDragSrc = null; return;
  }
  target.predecessor.push(_pertDragSrc);
  showToast(`依存関係を設定しました (#0${_pertDragSrc} → #0${targetId})`);
  renderApp();
  _pertDragSrc = null;
};

/* ── Side Panel ───────────────────────────────────────────── */
let _selectedId    = null;
let _autoSaveTimer = null;

function openPanel(id) {
  _selectedId = id;
  const t = allTasks.find(x => x.id == id);
  if (!t) return;

  document.getElementById('panel-taskId').innerText = `#0${id} 詳細設定`;
  document.getElementById('edit-task').value   = t.task;
  document.getElementById('edit-status').value = t.status;

  const sel  = document.getElementById('edit-predecessor');
  sel.innerHTML = allTasks.filter(x => x.id != id)
    .map(x => `<option value="${x.id}">#0${x.id} ${x.task}</option>`).join('');
  const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
  Array.from(sel.options).forEach(o => o.selected = preds.includes(Number(o.value)));

  document.getElementById('edit-pstart').value = t.planned_start || '';
  document.getElementById('edit-pend').value   = t.planned_end   || '';
  document.getElementById('edit-astart').value = t.actual_start  || '';
  document.getElementById('edit-aend').value   = t.actual_end    || '';
  document.getElementById('edit-memo').value   = t.memo          || '';

  document.getElementById('side-panel').classList.add('open');
  document.getElementById('layout-wrapper').classList.add('panel-open');
}

function closePanel() {
  document.getElementById('side-panel').classList.remove('open');
  document.getElementById('layout-wrapper').classList.remove('panel-open');
  clearTimeout(_autoSaveTimer);
  pushState();
}

function _populateStatusSelect() {
  const s = document.getElementById('edit-status');
  if (s) s.innerHTML = STATUS_ORDER.map(st => `<option value="${st}">${STATUS_LABEL[st]}</option>`).join('');
}

function autoSave() {
  if (!_selectedId) return;
  const t = allTasks.find(x => x.id == _selectedId);
  if (!t) return;

  t.task   = document.getElementById('edit-task').value;
  t.status = document.getElementById('edit-status').value;

  const sel     = document.getElementById('edit-predecessor');
  const newPred = Array.from(sel.selectedOptions).map(o => Number(o.value));

  const hasCycle = (curr, goal, seen = new Set()) => {
    if (curr === goal) return true;
    if (seen.has(curr)) return false;
    seen.add(curr);
    const task = allTasks.find(x => x.id == curr);
    const ps   = Array.isArray(task?.predecessor) ? task.predecessor : [];
    return ps.some(p => hasCycle(p, goal, seen));
  };

  let cycleFound = false;
  const finalPreds = newPred.filter(pid => {
    if (hasCycle(pid, t.id)) { cycleFound = true; return false; }
    return true;
  });
  if (cycleFound) {
    showToast('一部の依存関係は循環するため設定されませんでした');
    Array.from(sel.options).forEach(o => o.selected = finalPreds.includes(Number(o.value)));
  }
  t.predecessor   = finalPreds;
  t.planned_start = document.getElementById('edit-pstart').value;
  t.planned_end   = document.getElementById('edit-pend').value;
  t.actual_start  = document.getElementById('edit-astart').value;
  t.actual_end    = document.getElementById('edit-aend').value;
  t.memo          = document.getElementById('edit-memo').value;

  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(() => renderApp(false), 300);
}

/* ── Timeline Date Drag ───────────────────────────────────── */
let _drag = null;

function initDragDate(e, id, field) {
  e.stopPropagation(); e.preventDefault();
  const t = allTasks.find(x => x.id == id);
  _drag = {
    id, field,
    startX:      e.clientX,
    range:       _getTimelineRange(allTasks.filter(t => filterProjects.includes(t.project) && filterStatuses.includes(t.status))),
    initialTime: new Date(t[field] || new Date().toISOString().split('T')[0]).getTime(),
  };
  document.addEventListener('mousemove', _onDragMove);
  document.addEventListener('mouseup',   _onDragEnd);
}

function _onDragMove(e) {
  if (!_drag) return;
  const scroll = document.querySelector('.gantt-bars-scroll');
  if (!scroll) return;
  const span   = _drag.range.max - _drag.range.min;
  const deltaMs = ((e.clientX - _drag.startX) / scroll.offsetWidth) * span;
  const t = allTasks.find(x => x.id == _drag.id);
  if (t) t[_drag.field] = new Date(_drag.initialTime + deltaMs).toISOString().split('T')[0];
  renderApp(false);
}

function _onDragEnd() {
  if (_drag && _selectedId == _drag.id) {
    const t = allTasks.find(x => x.id == _drag.id);
    if (t) {
      document.getElementById('edit-pstart').value = t.planned_start || '';
      document.getElementById('edit-pend').value   = t.planned_end   || '';
      document.getElementById('edit-astart').value = t.actual_start  || '';
      document.getElementById('edit-aend').value   = t.actual_end    || '';
    }
  }
  if (_drag) pushState();
  _drag = null;
  document.removeEventListener('mousemove', _onDragMove);
  document.removeEventListener('mouseup',   _onDragEnd);
}

/* ── Tab Switching ────────────────────────────────────────── */
function switchTab(id) {
  document.querySelectorAll('.tab-btn').forEach(b =>
    b.classList.toggle('active', b.textContent.trim() === TAB_LABELS[id])
  );
  document.querySelectorAll('.tab-pane').forEach(p =>
    p.classList.toggle('active', p.id === id)
  );
  const toolbar = document.getElementById('timeline-toolbar');
  if (toolbar) toolbar.style.display = id === 'timeline' ? 'flex' : 'none';
}

function setTimelineView(v) {
  timelineView = v;
  const labelMap = { day: '日表示', week: '週表示', month: '月表示', quarter: '四半期', year: '年表示' };
  document.querySelectorAll('.view-btn').forEach(b =>
    b.classList.toggle('active', b.textContent.trim() === labelMap[v])
  );
  renderApp(false);
}

/* ── Toast ────────────────────────────────────────────────── */
function showToast(msg) {
  const el = document.getElementById('toast');
  el.innerText     = msg;
  el.style.display = 'block';
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.style.display = 'none', 1800);
}

/* ── Keyboard Shortcuts ───────────────────────────────────── */
document.addEventListener('keydown', e => {
  const tag = document.activeElement?.tagName.toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag)) return;
  if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (e.ctrlKey && (e.shiftKey && e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) { e.preventDefault(); redo(); }
});

/* ── Bootstrap ────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', fetchData);
