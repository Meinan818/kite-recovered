/** 全部题目（顺序即报告里的顺序） */
import type { Task } from "../src/types.ts";
import { basicTasks } from "./basic.ts";
import { advancedTasks } from "./advanced.ts";
import { robustTasks } from "./robust.ts";

export const allTasks: Task[] = [...basicTasks, ...advancedTasks, ...robustTasks];
