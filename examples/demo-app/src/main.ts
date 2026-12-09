import { INITIAL_TASKS, type TaskItem, type TaskPriority, type TaskStatus } from "./store";

let tasks: TaskItem[] = [...INITIAL_TASKS];

const COLUMNS: Array<{ key: TaskStatus; label: string }> = [
  { key: "todo", label: "To Do" },
  { key: "doing", label: "In Progress" },
  { key: "done", label: "Done" },
];

function moveTask(id: string, nextStatus: TaskStatus): void {
  tasks = tasks.map((t) => (t.id === id ? { ...t, status: nextStatus } : t));
  render();
}

function deleteTask(id: string): void {
  tasks = tasks.filter((t) => t.id !== id);
  render();
}

function addTask(title: string, priority: TaskPriority): void {
  const clean = title.trim();
  if (!clean) return;
  tasks = [
    { id: `t-${Date.now()}`, title: clean, status: "todo", priority, owner: "You" },
    ...tasks,
  ];
  render();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function render(): void {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="shell">
      <header>
        <div>
          <h1>Sprint Board</h1>
          <p class="subtitle">Wrapped live by Tornus — speak or type below to reshape this app in real time.</p>
        </div>
      </header>

      <form class="add-form" id="add-form">
        <input id="task-title" type="text" placeholder="Add a new task..." />
        <select id="task-priority">
          <option value="high">High</option>
          <option value="medium" selected>Medium</option>
          <option value="low">Low</option>
        </select>
        <button type="submit">Add Task</button>
      </form>

      <div class="board">
        ${COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.key);
          return `
            <section class="column">
              <h2>${col.label} (${colTasks.length})</h2>
              ${colTasks
                .map(
                  (t) => `
                  <article class="card">
                    <div class="card-title">${escapeHtml(t.title)}</div>
                    <div class="card-meta">
                      <span>${escapeHtml(t.owner)}</span>
                      <span class="badge ${t.priority}">${t.priority}</span>
                    </div>
                    <div class="card-actions">
                      ${col.key !== "todo" ? `<button data-move="${t.id}" data-to="todo">← To Do</button>` : ""}
                      ${col.key !== "doing" ? `<button data-move="${t.id}" data-to="doing">In Progress</button>` : ""}
                      ${col.key !== "done" ? `<button data-move="${t.id}" data-to="done">Done ✓</button>` : ""}
                      <button data-del="${t.id}">Remove</button>
                    </div>
                  </article>
                `
                )
                .join("")}
            </section>
          `;
        }).join("")}
      </div>
    </div>
  `;

  document.getElementById("add-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("task-title") as HTMLInputElement;
    const pri = document.getElementById("task-priority") as HTMLSelectElement;
    addTask(input.value, pri.value as TaskPriority);
  });

  app.querySelectorAll<HTMLButtonElement>("[data-move]").forEach((btn) => {
    btn.addEventListener("click", () => moveTask(btn.dataset.move!, btn.dataset.to as TaskStatus));
  });
  app.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((btn) => {
    btn.addEventListener("click", () => deleteTask(btn.dataset.del!));
  });
}

render();
