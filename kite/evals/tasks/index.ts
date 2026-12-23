/** 全部题目（顺序即报告里的顺序） */
import type { Task } from "../src/types.ts";
import { basicTasks } from "./basic.ts";
import { advancedTasks } from "./advanced.ts";
import { robustTasks } from "./robust.ts";
import { gitTasks } from "./git.ts";
import { scaleTasks } from "./scale.ts";
import { recoveryTasks } from "./recovery.ts";
import { r1Tasks } from "./r1.ts";

export const allTasks: Task[] = [...basicTasks, ...advancedTasks, ...robustTasks, ...gitTasks, ...scaleTasks, ...recoveryTasks, ...r1Tasks];
