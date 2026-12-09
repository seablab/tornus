export type TaskStatus = "todo" | "doing" | "done";
export type TaskPriority = "low" | "medium" | "high";

export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  owner: string;
}

export const INITIAL_TASKS: TaskItem[] = [
  { id: "t1", title: "Prime 1.55M-token Turn-1 context snapshot", status: "done", priority: "high", owner: "Savant" },
  { id: "t2", title: "Verify 99.98% multi-turn append caching", status: "done", priority: "high", owner: "Tornus" },
  { id: "t3", title: "Wire SubQ Snap behavioral decisions for courtyard NPCs", status: "doing", priority: "high", owner: "Snap" },
  { id: "t4", title: "Test live voice mutation inside Existing-App Wrap Mode", status: "todo", priority: "medium", owner: "Andrew" },
  { id: "t5", title: "Record 60-second live demo video for #BuiltWithSavant", status: "todo", priority: "low", owner: "Andrew" },
];
