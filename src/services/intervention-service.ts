import { stores, tasks, users } from "../data/store.js";
import type { RecommendedInterventionAction, RetailTask, TaskInterventionPlan, User } from "../domain/types.js";
import { AppError } from "../utils/errors.js";
import { canReadTask } from "./access-control.js";

function findStoreManager(task: RetailTask): User | undefined {
  return users.find((user) => user.role === "STORE_MANAGER" && user.storeIds.includes(task.storeId));
}

function findAvailableStaff(task: RetailTask): User | undefined {
  return users.find((user) => user.role === "STORE_STAFF" && user.storeIds.includes(task.storeId)) ?? findStoreManager(task);
}

function dueBy(now: Date, hours: number): Date {
  return new Date(now.getTime() + hours * 60 * 60 * 1000);
}

function hoursUntilDue(task: RetailTask, now: Date): number {
  return (task.dueAt.getTime() - now.getTime()) / 1000 / 60 / 60;
}

function createRiskReasons(task: RetailTask, now: Date): string[] {
  const store = stores.find((item) => item.id === task.storeId);
  const reasons: string[] = [];

  if (task.riskScore >= 80) reasons.push(`riskScore ${task.riskScore} is above the high-risk threshold`);
  if (hoursUntilDue(task, now) < 0) reasons.push("the task is overdue");
  if (task.evidenceStatus === "REJECTED") reasons.push(`evidence was rejected ${task.rejectionCount} time(s)`);
  if (task.evidenceStatus === "MISSING") reasons.push("required evidence has not been submitted");
  if ((store?.riskLevel ?? 0) >= 5) reasons.push(`store risk level ${store?.riskLevel} requires regional attention`);
  if (!task.assigneeId) reasons.push("the task has no assigned owner");

  return reasons;
}

function createRecommendedActions(task: RetailTask, now: Date): RecommendedInterventionAction[] {
  const actions: RecommendedInterventionAction[] = [];
  const availableStaff = findAvailableStaff(task);
  const storeManager = findStoreManager(task);

  if (task.riskScore >= 80 || hoursUntilDue(task, now) < 0) {
    actions.push({
      type: "ESCALATE_TO_REGION_MANAGER",
      reason: "High-risk or overdue work needs regional manager visibility before the next operating window.",
      dueBy: dueBy(now, 2),
    });
  }

  if (task.evidenceStatus === "REJECTED") {
    actions.push({
      type: "REQUEST_EVIDENCE_RESUBMISSION",
      reason: "Rejected evidence blocks completion and should be resubmitted with the rejection reason addressed.",
      recommendedAssigneeId: task.assigneeId ?? availableStaff?.id,
      dueBy: dueBy(now, 4),
    });
  }

  if (!task.assigneeId && availableStaff) {
    actions.push({
      type: "REASSIGN_TO_AVAILABLE_STAFF",
      reason: "The task has no owner, so the system recommends a staff member from the same store.",
      recommendedAssigneeId: availableStaff.id,
      dueBy: dueBy(now, 1),
    });
  }

  if (storeManager && (task.evidenceStatus === "MISSING" || task.riskScore >= 80)) {
    actions.push({
      type: "CONTACT_STORE_MANAGER",
      reason: "Store manager confirmation is recommended when evidence or execution risk remains unresolved.",
      recommendedAssigneeId: storeManager.id,
      dueBy: dueBy(now, 3),
    });
  }

  return actions;
}

export function generateTaskInterventionPlan(actor: User, taskId: string, now = new Date()): TaskInterventionPlan {
  const task = tasks.find((item) => item.id === taskId);
  if (!task) throw new AppError("Task not found", 404);
  if (!canReadTask(actor, task)) throw new AppError("You cannot access this task", 403);

  const riskReasons = createRiskReasons(task, now);
  const recommendedActions = createRecommendedActions(task, now);
  const confidence = Math.min(0.95, 0.45 + riskReasons.length * 0.1 + recommendedActions.length * 0.08);

  return {
    taskId: task.id,
    generatedAt: now,
    riskReasons,
    recommendedActions,
    confidence,
    reviewNotes: [
      "The intervention plan is advisory and does not change task status, assignee, or evidence state automatically.",
      "A regional manager should confirm staffing and operating context before acting on the recommendation.",
    ],
  };
}
