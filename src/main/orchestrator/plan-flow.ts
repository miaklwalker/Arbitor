import { z } from "zod";

export const planQuestionsSchema = z.object({
    questions: z.array(z.string().trim().min(1)).max(5),
});

export const planDraftSchema = z.object({
    markdown: z.string().trim().min(1),
});

export function planDraftPrompt(idea: string, answers: readonly { question: string; answer: string }[]): string {
    return JSON.stringify({ idea, clarifications: answers });
}
