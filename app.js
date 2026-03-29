/* ============================================================
   app.js — Task Pro Dashboard
   Fixes applied:
   C-1: Timeline bar overrun (null actual_end → in-progress style, not "today")
   C-2: Kanban完了 column hidden by panel → layout-wrapper.panel-open margin
   M-1: Timeline view buttons (separate toolbar, reliable switchTab)
   M-2: Schedule headers now Japanese in HTML
   M-3: PERT リリース missing → dynamic SVG width, <defs> at top
   M-4: autoSave debounced 300ms, no per-keystroke full re-render
   m-1: Schedule actual_end column added
   m-2: SVG defs built via string at top (not innerHTML+=)
   m-4: Gantt-style fixed left label column
   ============================================================ */

let allTasks = [];
let filterProjects = [];
let filterStatuses = [];
let timelineView = 'week';

const statusOrder = ['Not Started', 'Ready', 'In Progress', 'Pending', 'Done'];
const statusMap = {
  'Not Started': '未着手',
  'Ready':       '着手可',
  'In Progress': '進行中',
  'Pending':     '保留中',
  'Done':        '完了済'
};

/* ==============================
   Undo / Redo (64-step buffer)
   ============================== */
const history    = [];
const redoStack  = [];
const MAX_HISTORY = 64;

function pushState() {
  const snap = JSON.stringify(allTasks);
  if (history.length > 0 && history[history.length - 1] === snap) return;
  history.push(snap);
  if (history.length > MAX_HISTORY) history.shift();
  redoStack.length = 0;
  updateActionButtons();
}

function undo() {
  if (history.length < 2) return;
  redoStack.push(history.pop());
  allTasks = JSON.parse(history[history.length - 1]);
  renderApp(false);
  showToast('元に戻しました');
  updateActionButtons();
}

function redo() {
  if (redoStack.length === 0) return;
  const next = redoStack.pop();
  history.push(next);
  allTasks = JSON.parse(next);
  renderApp(false);
  showToast('やり直しました');
  updateActionButtons();
}

function updateActionButtons() {
  document.getElementById('undo-btn').disabled = history.length < 2;
  document.getElementById('redo-btn').disabled = redoStack.length === 0;
}

/* ==============================
   Data Loading
   ============================== */
async function fetchData() {
  try {
    const savedData = localStorage.getItem('TaskTask_Data');
    if (savedData) {
      allTasks = JSON.parse(savedData);
      showToast('前回のデータを復元しました');
    } else {
      const res = await fetch('./TaskDatabase.json?' + Date.now()); // bypass cache
      allTasks = await res.json();
    }
    
    // Data migration
    allTasks.forEach(t => {
      if (!Array.isArray(t.predecessor)) {
        t.predecessor = t.predecessor ? [Number(t.predecessor)] : [];
      }
    });

    const pjs = [...new Set(allTasks.map(t => t.project))];
    filterProjects = [...pjs];
    filterStatuses = [...statusOrder];
    history.push(JSON.stringify(allTasks));
    initFilters(pjs);
    populatePanelSelects();
    renderApp(false);
  } catch (err) {
    console.error('Fetch error:', err);
    showToast('データの読み込みに失敗しました');
  }
}

/* ==============================
   Filters
   ============================== */
function initFilters(projects) {
  document.getElementById('project-filters').innerHTML = projects.map(p =>
    `<label class="filter-item"><input type="checkbox" checked onchange="toggleFilter('project','${p}')">${p}</label>`
  ).join('');
  document.getElementById('status-filters').innerHTML = statusOrder.map(s =>
    `<label class="filter-item"><input type="checkbox" checked onchange="toggleFilter('status','${s}')">${statusMap[s]}</label>`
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

/* ==============================
   Main Render
   ============================== */
async function updateHashDisplay() {
  const hashEl = document.getElementById('json-hash');
  if (!hashEl) return;
  const data = JSON.stringify(allTasks);
  const hashBuffer = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(data));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  hashEl.innerText = 'SHA-1: ' + hashHex.substring(0, 6);
}

function renderApp(shouldPush = true) {
  if (shouldPush) pushState();
  localStorage.setItem('TaskTask_Data', JSON.stringify(allTasks));
  updateHashDisplay();
  const tasks = allTasks.filter(t =>
    filterProjects.includes(t.project) && filterStatuses.includes(t.status)
  );
  renderStats(tasks);
  renderKanban(tasks);
  renderScheduleTable(tasks);
  renderTimeline(tasks);
  renderPERT(tasks);
}

/* ==============================
   Stats Bar
   ============================== */
function renderStats() {
  const con = document.getElementById('stats-summary');
  const counts = { Total: allTasks.length };
  statusOrder.forEach(s => counts[s] = 0);
  allTasks.forEach(t => { if (counts[t.status] !== undefined) counts[t.status]++; });
  con.innerHTML =
    `<div class="stat-box"><span class="stat-label">合計</span><span class="stat-num">${counts.Total}</span></div>` +
    statusOrder.map(s =>
      `<div class="stat-box"><span class="stat-label">${statusMap[s]}</span><span class="stat-num">${counts[s]}</span></div>`
    ).join('');
}

/* ==============================
   Task Management
   ============================== */
function resetAllTasks() {
  if (confirm('すべてのタスクを削除して最初からやり直しますか？\n（この操作は「戻る」ボタンで取り消せます）')) {
    allTasks = [];
    filterProjects = [];
    initFilters([]);
    showToast('すべてのタスクを削除しました');
    renderApp(true);
  }
}

function addNewTask() {
  const nextId = allTasks.length > 0 ? Math.max(...allTasks.map(t => t.id)) + 1 : 1;
  const proj = filterProjects.length === 1 ? filterProjects[0] : (allTasks[0]?.project || 'New Project');
  const d = new Date();
  const dStart = d.toISOString().split('T')[0];
  d.setDate(d.getDate() + 1);
  const dEnd = d.toISOString().split('T')[0];

  const newTask = {
    id: nextId,
    project: proj,
    task: '新しいタスク',
    status: 'Not Started',
    predecessor: [],
    planned_start: dStart,
    planned_end: dEnd,
    actual_start: null,
    actual_end: null,
    memo: ''
  };

  allTasks.push(newTask);
  showToast('タスクを追加しました');
  renderApp(true); // Pushes history
  openPanel(nextId);
}

/* ==============================
   Kanban Board
   ============================== */
function renderKanban(tasks) {
  const board = document.getElementById('kanban-board');
  if (!board) return;
  board.innerHTML = '';

  statusOrder.forEach(st => {
    const col = document.createElement('div');
    col.className = 'kanban-col';
    col.innerHTML = `<div class="col-title">${statusMap[st]}</div>`;

    col.addEventListener('dragover', e => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', e => {
      if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over');
    });
    col.addEventListener('drop', e => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const taskId = e.dataTransfer.getData('taskId');
      const task = allTasks.find(t => t.id == taskId);
      if (task && task.status !== st) {
        task.status = st;
        showToast(`${task.task} → ${statusMap[st]}`);
        renderApp();
      }
    });

    tasks.filter(t => t.status === st).forEach(t => {
      const card = document.createElement('div');
      card.className = 'card';
      card.draggable = true;
      card.innerHTML = `
        <div class="card-project">${t.project}</div>
        <div class="card-title">${t.task}</div>
        <div class="card-meta">
          <span>#0${t.id}</span>
          <span class="card-status">${statusMap[t.status]}</span>
        </div>
      `;
      card.addEventListener('dragstart', e => {
        e.dataTransfer.setData('taskId', t.id);
        setTimeout(() => card.style.opacity = '0.4', 0);
      });
      card.addEventListener('dragend', () => card.style.opacity = '1');
      card.addEventListener('dblclick', () => openPanel(t.id));
      col.appendChild(card);
    });
    board.appendChild(col);
  });
}

/* ==============================
   Schedule Table (工程表)
   ============================== */
function renderScheduleTable(tasks) {
  const body = document.getElementById('schedule-body');
  if (!body) return;
  body.innerHTML = tasks.map(t => {
    const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
    const predStr = preds.map(pid => '#0' + pid).join(', ') || '－';
    return `<tr ondblclick="openPanel(${t.id})">
      <td>#0${t.id}</td>
      <td>${t.project}</td>
      <td style="font-weight:800">${t.task}</td>
      <td>${predStr}</td>
      <td>${t.planned_start || '－'}</td>
      <td>${t.planned_end  || '－'}</td>
      <td>${t.actual_start || '－'}</td>
      <td>${t.actual_end   || '－'}</td>
      <td><span class="status-badge">${statusMap[t.status]}</span></td>
    </tr>`;
  }).join('');
}

/* ==============================
   Timeline — Gantt-style
   FIX C-1: actual_end=null → in-progress bar (dashed), never extends to "today-as-data"
   FIX m-4: Left label column
   ============================== */
function renderTimeline(tasks) {
  const wrapper = document.getElementById('gantt-wrapper');
  if (!wrapper) return;

  const now   = new Date();
  const range = getTimelineRange(tasks);
  const span  = range.max - range.min;

  function toPct(dateStr) {
    if (!dateStr) return null;
    const d = new Date(dateStr);
    return Math.max(0, Math.min(100, ((d - range.min) / span) * 100));
  }

  const todayPct = ((now - range.min) / span) * 100;
  const showToday = todayPct >= 0 && todayPct <= 100;

  // Build grid headers
  const dayItems = [], cwItems = [], monthItems = [], quarterItems = [], yearItems = [];
  let cur = new Date(range.min);
  cur.setHours(0,0,0,0);
  let currentYear = cur.getFullYear();
  let currentMonth = cur.getMonth();
  let currentQuarter = Math.floor(currentMonth / 3) + 1;
  let yearStart = cur.getTime();
  let monthStart = cur.getTime();
  let quarterStart = cur.getTime();
  
  function getISOWeek(d) {
    const date = new Date(d.getTime());
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + 3 - (date.getDay() + 6) % 7);
    const week1 = new Date(date.getFullYear(), 0, 4);
    return 1 + Math.round(((date.getTime() - week1.getTime()) / 86400000 - 3 + (week1.getDay() + 6) % 7) / 7);
  }
  let currentCW = getISOWeek(cur);
  let cwStart = cur.getTime();

  while (cur <= range.max) {
    const t = cur.getTime();
    const nextDay = new Date(cur);
    nextDay.setDate(nextDay.getDate() + 1);
    
    if (timelineView === 'day' || timelineView === 'week') {
      dayItems.push({ label: cur.getDate(), start: t, end: nextDay.getTime() });
    }
    
    if (nextDay.getFullYear() !== currentYear || nextDay > range.max) {
      yearItems.push({ label: currentYear + '年', start: yearStart, end: nextDay.getTime() });
      currentYear = nextDay.getFullYear();
      yearStart = nextDay.getTime();
    }
    
    let nextQ = Math.floor(nextDay.getMonth() / 3) + 1;
    if (nextQ !== currentQuarter || nextDay.getFullYear() !== new Date(quarterStart).getFullYear() || nextDay > range.max) {
      if (nextDay > range.max) nextQ = currentQuarter;
      quarterItems.push({ label: 'Q' + currentQuarter, start: quarterStart, end: nextDay.getTime() });
      currentQuarter = Math.floor(nextDay.getMonth() / 3) + 1;
      quarterStart = nextDay.getTime();
    }

    if (nextDay.getMonth() !== currentMonth || nextDay.getFullYear() !== new Date(monthStart).getFullYear() || nextDay > range.max) {
      monthItems.push({ label: (currentMonth + 1) + '月', start: monthStart, end: nextDay.getTime() });
      currentMonth = nextDay.getMonth();
      monthStart = nextDay.getTime();
    }
    
    if (nextDay.getDay() === 1 || nextDay > range.max) {
      cwItems.push({ label: 'CW' + currentCW, start: cwStart, end: nextDay.getTime() });
      currentCW = getISOWeek(nextDay);
      cwStart = nextDay.getTime();
    }
    cur = nextDay;
  }

  // Decide which layers to show
  let layers = [];
  if (timelineView === 'day') {
     layers = [
       { items: yearItems,   cls: 'gh-year' },
       { items: monthItems,  cls: 'gh-month' },
       { items: cwItems,     cls: 'gh-cw' },
       { items: dayItems,    cls: 'gh-day' }
     ];
  } else if (timelineView === 'week') {
     layers = [
       { items: yearItems,   cls: 'gh-year' },
       { items: monthItems,  cls: 'gh-month' },
       { items: cwItems,     cls: 'gh-cw' }
     ];
  } else if (timelineView === 'month') {
     layers = [
       { items: yearItems,   cls: 'gh-year' },
       { items: monthItems,  cls: 'gh-month' }
     ];
  } else if (timelineView === 'quarter') {
     layers = [
       { items: yearItems,   cls: 'gh-year' },
       { items: quarterItems, cls: 'gh-quarter' }
     ];
  } else if (timelineView === 'year') {
     layers = [
       { items: yearItems,   cls: 'gh-year' }
     ];
  }

  const layerHeight = layers.length ? 80 / layers.length : 80;

  let headerHtml = `<div class="gantt-header-bars" style="height: 80px;">`;
  layers.forEach((layer, i) => {
    let ht = `<div class="gh-layer ${layer.cls}" style="top: ${i * layerHeight}px; height: ${layerHeight}px; line-height: ${layerHeight}px;">`;
    for (const item of layer.items) {
      const pL = Math.max(0, ((item.start - range.min.getTime()) / span) * 100);
      const pR = Math.min(100, ((item.end - range.min.getTime()) / span) * 100);
      const w = pR - pL;
      if (w > 0) ht += `<div class="gh-cell" style="left:${pL}%; width:${w}%">${item.label}</div>`;
    }
    ht += `</div>`;
    headerHtml += ht;
  });
  headerHtml += `</div>`;

  let gridItems = [];
  if (timelineView === 'day') gridItems = dayItems;
  else if (timelineView === 'week') gridItems = cwItems;
  else if (timelineView === 'month') gridItems = monthItems;
  else if (timelineView === 'quarter') gridItems = quarterItems;
  else if (timelineView === 'year') gridItems = yearItems;

  let gridHtml = `<div class="gantt-grid-bg" style="z-index: 0;">`;
  for (const item of gridItems) {
    const pL = Math.max(0, ((item.start - range.min.getTime()) / span) * 100);
    gridHtml += `<div class="gg-line" style="left:${pL}%"></div>`;
  }
  gridHtml += `</div>`;

  // Scale widths depending on view mode
  const pixelsPerDay = 
    timelineView === 'day' ? 35 : 
    timelineView === 'week' ? 12 : 
    timelineView === 'month' ? 3 :
    timelineView === 'quarter' ? 0.8 : 0.3;
  const minWidth = Math.max(800, Math.ceil((span / 86400000) * pixelsPerDay));

  // Build label column HTML
  const labelsHtml = tasks.map(t =>
    `<div class="gantt-label" ondblclick="openPanel(${t.id})">${t.task}</div>`
  ).join('');

  // Build bars HTML
  const rowsHtml = tasks.map(t => {
    const pL = toPct(t.planned_start);
    const pR = toPct(t.planned_end);
    const aL = toPct(t.actual_start);
    const aR = toPct(t.actual_end);

    const aInProgress = t.actual_start && !t.actual_end;
    const aTodayPct = Math.max(0, Math.min(100, todayPct));

    const plannedBar = (pL !== null && pR !== null)
      ? `<div class="bar-planned" id="p-bar-${t.id}" style="left:${pL}%;width:${Math.max(0.5, pR - pL)}%">
           <div class="handle handle-left"  onmousedown="initDragDate(event,${t.id},'planned_start')"></div>
           <div class="handle handle-right" onmousedown="initDragDate(event,${t.id},'planned_end')"></div>
         </div>` : '';

    const actualBar = aL !== null
      ? (() => {
          const w = aInProgress
            ? Math.max(0.5, aTodayPct - aL)
            : (aR !== null ? Math.max(0.5, aR - aL) : 0);
          const rightHandle = (!aInProgress && aR !== null)
            ? `<div class="handle handle-right" onmousedown="initDragDate(event,${t.id},'actual_end')"></div>` : '';
          return `<div class="bar-actual ${aInProgress ? 'bar-in-progress' : ''}" id="a-bar-${t.id}"
                       style="left:${aL}%;width:${w}%">
                   <div class="handle handle-left" onmousedown="initDragDate(event,${t.id},'actual_start')"></div>
                   ${rightHandle}
                 </div>`;
        })()
      : '';

    return `<div class="gantt-row-bars" id="tl-${t.id}" onclick="selectTimeline(this)" style="position:relative; z-index:1;">
              ${plannedBar}${actualBar}
            </div>`;
  }).join('');

  const todayLineHtml = showToday
    ? `<div class="today-line" style="left:${todayPct}%; z-index:30;"><span class="today-label" style="top:84px">TODAY</span></div>`
    : '';

  wrapper.innerHTML = `
    <div class="gantt-labels">
      <div class="gantt-label-header">タスク名</div>
      ${labelsHtml}
    </div>
    <div class="gantt-bars-scroll">
      <div class="gantt-bars-inner" style="min-width: ${minWidth}px">
        ${gridHtml}
        ${headerHtml}
        ${todayLineHtml}
        ${rowsHtml}
      </div>
    </div>
  `;

  // Attach dblclick to rows
  tasks.forEach(t => {
    const row = document.getElementById(`tl-${t.id}`);
    if (row) row.addEventListener('dblclick', () => openPanel(t.id));
  });
}

function getTimelineRange(tasks) {
  const dates = [];
  tasks.forEach(t => {
    ['planned_start', 'planned_end', 'actual_start', 'actual_end'].forEach(f => {
      if (t[f]) dates.push(new Date(t[f]));
    });
  });
  dates.push(new Date()); // always include today

  if (dates.length === 0) {
    const now = new Date();
    return { min: now, max: new Date(now.getTime() + 60 * 24 * 3600 * 1000) };
  }

  let min = new Date(Math.min(...dates));
  let max = new Date(Math.max(...dates));

  const bufferDays = 
    timelineView === 'year' ? 365 :
    timelineView === 'quarter' ? 90 :
    timelineView === 'month' ? 60 : 
    timelineView === 'week' ? 14 : 3;
  min.setDate(min.getDate() - bufferDays);
  max.setDate(max.getDate() + bufferDays);
  return { min, max };
}

function selectTimeline(el) {
  document.querySelectorAll('.gantt-row-bars').forEach(v => v.classList.remove('selected'));
  el.classList.add('selected');
}

/* ==============================
   PERT Chart
   FIX M-3: Dynamic SVG width so all nodes visible
   FIX m-2: <defs> built at top of SVG, not innerHTML+=
   ============================== */
function renderPERT(tasks) {
  const canvas = document.getElementById('pert-canvas');
  if (!canvas) return;

  // Rank calculation (topological)
  const ranks = {};
  function getRank(tid, visited = new Set()) {
    if (ranks[tid] !== undefined) return ranks[tid];
    if (visited.has(tid)) return 0; // Prevent infinite loop in cycles
    visited.add(tid);
    
    const t = allTasks.find(x => x.id == tid);
    if (!t || !t.predecessor || t.predecessor.length === 0) return (ranks[tid] = 0);
    
    const predRanks = t.predecessor.map(pid => getRank(pid, new Set(visited)));
    return (ranks[tid] = Math.max(...predRanks) + 1);
  }
  tasks.forEach(t => getRank(t.id));

  // Group by rank
  const rankGroups = {};
  tasks.forEach(t => {
    const r = ranks[t.id] ?? 0;
    if (!rankGroups[r]) rankGroups[r] = [];
    rankGroups[r].push(t.id);
  });

  const nodeW = 170, nodeH = 64, gapX = 270, gapY = 130, padX = 50, padY = 70;
  const maxRank = Math.max(0, ...Object.keys(rankGroups).map(Number));
  const maxRows = Math.max(1, ...Object.values(rankGroups).map(g => g.length));

  // FIX M-3: calculate required SVG dimensions
  const svgW = padX + (maxRank + 1) * gapX + nodeW + padX;
  const svgH = padY + maxRows * gapY + padY;

  const nodes = {};
  const linesArr = [];
  const nodesArr = [];

  Object.keys(rankGroups).sort((a, b) => a - b).forEach(r => {
    const group = rankGroups[r];
    group.forEach((tid, i) => {
      const x = padX + Number(r) * gapX;
      const y = padY + i * gapY;
      nodes[tid] = { x, y };

      const t = allTasks.find(x => x.id == tid);
      const preds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);

      // Draw arrows from predecessors
      preds.forEach(pid => {
        if (nodes[pid]) {
          const p = nodes[pid];
          const x1 = p.x + nodeW;
          const y1 = p.y + nodeH / 2;
          const x2 = x;
          const y2 = y + nodeH / 2;

          if (Math.abs(y1 - y2) < 2) {
            linesArr.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ff6f61" stroke-width="2" marker-end="url(#arrow)"/>`);
          } else {
            const dx = Math.max(20, (x2 - x1) * 0.4);
            const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            linesArr.push(`<path d="${path}" fill="none" stroke="#ff6f61" stroke-width="2" marker-end="url(#arrow)"/>`);
          }
        }
      });

      // Node box
      const label = t.task.length > 14 ? t.task.substring(0, 13) + '…' : t.task;
      const isDone = t.status === 'Done';
      const borderColor = isDone ? '#059669' : 'var(--primary)';
      const fillColor   = isDone ? '#ecfdf5' : 'white';
      nodesArr.push(`
        <g class="pert-node" data-id="${t.id}" style="cursor:pointer"
           onmousedown="startPertDrag(event, ${t.id})"
           onmouseup="endPertDrag(event, ${t.id})">
          <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="10"
                fill="${fillColor}" stroke="${borderColor}" stroke-width="2.5"/>
          <text x="${x + nodeW / 2}" y="${y + 25}" text-anchor="middle"
                font-size="14" font-weight="900" font-family="Inter, sans-serif"
                fill="${isDone ? '#059669' : '#1e3a8a'}">${label}</text>
          <text x="${x + nodeW / 2}" y="${y + 47}" text-anchor="middle"
                font-size="11" font-family="Inter, sans-serif"
                fill="${isDone ? '#059669' : '#64748b'}">${statusMap[t.status]}</text>
        </g>`);
    });
  });

  // FIX m-2: defs first, then lines, then nodes
  canvas.innerHTML = `
    <svg width="${svgW}" height="${svgH}" xmlns="http://www.w3.org/2000/svg"
         style="min-width:${svgW}px; display:block">
      <defs>
        <marker id="arrow" markerWidth="9" markerHeight="7" refX="8" refY="3.5" orient="auto">
          <polygon points="0 0, 9 3.5, 0 7" fill="#ff6f61"/>
        </marker>
      </defs>
      ${linesArr.join('\n')}
      ${nodesArr.join('\n')}
    </svg>`;

  // Attach dblclick after render
  canvas.querySelectorAll('.pert-node').forEach(g => {
    g.addEventListener('dblclick', () => openPanel(Number(g.dataset.id)));
  });
}

/* ==============================
   PERT Drag & Drop
   ============================== */
let pertDragSource = null;

window.startPertDrag = function(e, id) {
  if (e.button !== 0) return;
  pertDragSource = id;
};

document.addEventListener('mouseup', () => {
  setTimeout(() => { pertDragSource = null; }, 0);
});

window.endPertDrag = function(e, targetId) {
  if (!pertDragSource || pertDragSource === targetId) return;

  const target = allTasks.find(x => x.id == targetId);
  if (!target) return;
  
  target.predecessor = Array.isArray(target.predecessor) ? target.predecessor : (target.predecessor ? [target.predecessor] : []);

  if (target.predecessor.includes(pertDragSource)) return;

  // targetId becomes successor, pertDragSource becomes predecessor
  function checkCycle(currId, goalId) {
    if (currId === goalId) return true;
    const task = allTasks.find(x => x.id == currId);
    if (!task || !task.predecessor) return false;
    const preds = Array.isArray(task.predecessor) ? task.predecessor : [task.predecessor];
    return preds.some(p => checkCycle(p, goalId));
  }
  
  if (checkCycle(pertDragSource, targetId)) {
    showToast('循環依存になるため設定できません');
    pertDragSource = null;
    return;
  }
  
  target.predecessor.push(pertDragSource);
  showToast(`依存関係を設定しました (#0${pertDragSource} → #0${targetId})`);
  renderApp();
  pertDragSource = null;
};

/* ==============================
   Side Panel
   ============================== */
let selectedTaskId = null;
let _autoSaveTimer = null;

function openPanel(id) {
  selectedTaskId = id;
  const t = allTasks.find(x => x.id == id);
  if (!t) return;

  document.getElementById('panel-taskId').innerText = `#0${id} 詳細設定`;
  document.getElementById('edit-task').value   = t.task;
  document.getElementById('edit-status').value = t.status;
  
  const predSelect = document.getElementById('edit-predecessor');
  if (predSelect) {
    predSelect.innerHTML = 
      allTasks.filter(x => x.id != id).map(x => 
        `<option value="${x.id}">#0${x.id} ${x.task}</option>`
      ).join('');
    
    const currentPreds = Array.isArray(t.predecessor) ? t.predecessor : (t.predecessor ? [t.predecessor] : []);
    Array.from(predSelect.options).forEach(opt => {
      opt.selected = currentPreds.includes(Number(opt.value));
    });
  }

  document.getElementById('edit-pstart').value = t.planned_start || '';
  document.getElementById('edit-pend').value   = t.planned_end   || '';
  document.getElementById('edit-astart').value = t.actual_start  || '';
  document.getElementById('edit-aend').value   = t.actual_end    || '';
  document.getElementById('edit-memo').value   = t.memo          || '';

  document.getElementById('side-panel').classList.add('open');
  // FIX C-2: push main content left so all kanban columns remain visible
  document.getElementById('layout-wrapper').classList.add('panel-open');
}

function closePanel() {
  document.getElementById('side-panel').classList.remove('open');
  document.getElementById('layout-wrapper').classList.remove('panel-open');
  clearTimeout(_autoSaveTimer);
  pushState(); // commit to history on close
}

function populatePanelSelects() {
  const s = document.getElementById('edit-status');
  if (s) s.innerHTML = statusOrder.map(st =>
    `<option value="${st}">${statusMap[st]}</option>`
  ).join('');
}

// FIX M-4: Debounced autoSave — update data immediately, re-render after 300ms idle
function autoSave() {
  if (!selectedTaskId) return;
  const t = allTasks.find(x => x.id == selectedTaskId);
  if (!t) return;

  // Write to data immediately (no re-render yet)
  t.task          = document.getElementById('edit-task').value;
  t.status        = document.getElementById('edit-status').value;
  
  const predSelect = document.getElementById('edit-predecessor');
  const newPreds = Array.from(predSelect.selectedOptions).map(opt => Number(opt.value));
  
  // Cycle detection
  function detectCycle(currentId, goalId, checked = new Set()) {
    if (currentId === goalId) return true;
    if (checked.has(currentId)) return false;
    checked.add(currentId);
    const task = allTasks.find(x => x.id == currentId);
    if (!task || !task.predecessor) return false;
    const ps = Array.isArray(task.predecessor) ? task.predecessor : [task.predecessor];
    return ps.some(p => detectCycle(p, goalId, checked));
  }

  let finalPreds = [];
  let circleFound = false;
  newPreds.forEach(pid => {
    if (detectCycle(pid, t.id)) {
      circleFound = true;
    } else {
      finalPreds.push(pid);
    }
  });

  if (circleFound) {
    showToast('一部の依存関係は循環するため設定されませんでした');
    Array.from(predSelect.options).forEach(opt => {
      opt.selected = finalPreds.includes(Number(opt.value));
    });
  }
  t.predecessor = finalPreds;

  t.planned_start = document.getElementById('edit-pstart').value;
  t.planned_end   = document.getElementById('edit-pend').value;
  t.actual_start  = document.getElementById('edit-astart').value;
  t.actual_end    = document.getElementById('edit-aend').value;
  t.memo          = document.getElementById('edit-memo').value;

  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(() => renderApp(false), 300);
}

/* ==============================
   Drag Handles — Date Edit on Timeline
   ============================== */
let activeDrag = null;

function initDragDate(e, id, field) {
  e.stopPropagation();
  e.preventDefault();
  const tasks = allTasks.filter(t =>
    filterProjects.includes(t.project) && filterStatuses.includes(t.status)
  );
  const t = allTasks.find(x => x.id == id);
  const initialDateStr = t[field] || new Date().toISOString().split('T')[0];
  const initialTime = new Date(initialDateStr).getTime();

  activeDrag = { 
    id, 
    field, 
    startX: e.clientX, 
    range: getTimelineRange(tasks),
    initialTime: initialTime
  };
  document.addEventListener('mousemove', _onDragMove);
  document.addEventListener('mouseup', _onDragEnd);
}

function _onDragMove(e) {
  if (!activeDrag) return;
  const scroll = document.querySelector('.gantt-bars-scroll');
  if (!scroll) return;

  const dx      = e.clientX - activeDrag.startX;
  const pW      = scroll.offsetWidth;
  const span    = activeDrag.range.max - activeDrag.range.min;
  const deltaMs = (dx / pW) * span;

  const t = allTasks.find(x => x.id == activeDrag.id);
  if (!t) return;

  t[activeDrag.field] = new Date(activeDrag.initialTime + deltaMs).toISOString().split('T')[0];
  renderApp(false); // visual update without history push
}

function _onDragEnd() {
  if (activeDrag) {
    // Reflect updated dates in open panel
    if (selectedTaskId == activeDrag.id) {
      const t = allTasks.find(x => x.id == activeDrag.id);
      if (t) {
        document.getElementById('edit-pstart').value = t.planned_start || '';
        document.getElementById('edit-pend').value   = t.planned_end   || '';
        document.getElementById('edit-astart').value = t.actual_start  || '';
        document.getElementById('edit-aend').value   = t.actual_end    || '';
      }
    }
    pushState(); // commit drag result to history
  }
  activeDrag = null;
  document.removeEventListener('mousemove', _onDragMove);
  document.removeEventListener('mouseup', _onDragEnd);
}

/* ==============================
   Tab Switching
   FIX M-1: Reliable tab matching + timeline toolbar toggle
   ============================== */
const TAB_LABELS = {
  kanban:   'Kanban',
  timeline: 'タイムライン',
  schedule: '工程表',
  pert:     'PERT図'
};

function switchTab(id) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));

  document.querySelectorAll('.tab-btn').forEach(b => {
    if (b.textContent.trim() === TAB_LABELS[id]) b.classList.add('active');
  });

  const pane = document.getElementById(id);
  if (pane) pane.classList.add('active');

  // Show/hide timeline toolbar
  const toolbar = document.getElementById('timeline-toolbar');
  if (toolbar) toolbar.style.display = id === 'timeline' ? 'flex' : 'none';
}

function setTimelineView(v) {
  timelineView = v;
  const labelMap = { day: '日表示', week: '週表示', month: '月表示', quarter: '四半期', year: '年表示' };
  document.querySelectorAll('.view-btn').forEach(b => {
    b.classList.toggle('active', b.textContent.trim() === labelMap[v]);
  });
  renderApp(false);
}

/* ==============================
   JSON Import / Export
   ============================== */
async function exportJSON() {
  const jsonStr = JSON.stringify(allTasks, null, 2);
  try {
    if (window.showSaveFilePicker) {
      const handle = await window.showSaveFilePicker({
        suggestedName: 'TaskDatabase.json',
        types: [{
          description: 'JSON Files',
          accept: { 'application/json': ['.json'] },
        }],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonStr);
      await writable.close();
      showToast('JSONを書き出しました');
    } else {
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = 'TaskDatabase_Export.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('JSONを書き出しました');
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      console.error(e);
      showToast('書き出しに失敗しました');
    }
  }
}

function importJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      allTasks = JSON.parse(ev.target.result);
      const pjs = [...new Set(allTasks.map(t => t.project))];
      filterProjects = [...pjs];
      filterStatuses = [...statusOrder];
      initFilters(pjs);
      populatePanelSelects();
      renderApp();
      showToast('JSONを読み込みました');
    } catch {
      showToast('JSONの解析に失敗しました');
    }
  };
  reader.readAsText(file);
  e.target.value = ''; // allow re-import of same file
}

/* ==============================
   Toast
   ============================== */
function showToast(msg) {
  const el = document.getElementById('toast');
  el.innerText = msg;
  el.style.display = 'block';
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.style.display = 'none', 1800);
}

/* ==============================
   Keyboard Shortcuts
   ============================== */
document.addEventListener('keydown', e => {
  const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  const key = e.key.toLowerCase();
  
  if (e.ctrlKey && !e.shiftKey && key === 'z') {
    e.preventDefault();
    undo();
  } else if ((e.ctrlKey && e.shiftKey && key === 'z') || (e.ctrlKey && key === 'y')) {
    e.preventDefault();
    redo();
  }
});

/* ==============================
   Init
   ============================== */
document.addEventListener('DOMContentLoaded', fetchData);
