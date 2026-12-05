import { z } from "zod";

export const safeUrl = z.string().max(2048).url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "Source links must use HTTPS.");
export const sourceSchema = z.object({
  id: z.string().min(1).max(100), title: z.string().max(300), url: safeUrl,
});
export const topicSchema = z.object({
  id: z.string().min(1).max(100), title: z.string().trim().min(1).max(300),
  description: z.string().max(4000), minutes: z.number().int().min(15).max(600),
  resources: z.array(z.object({
    title: z.string().max(300), url: safeUrl,
    type: z.enum(["reading", "video", "slides", "past-paper"]),
  })).max(12),
});
export const courseSchema = z.object({
  id: z.string().min(1).max(100), code: z.string().trim().min(2).max(60),
  name: z.string().max(200), instructor: z.string().trim().min(1).max(160),
  examStatus: z.enum(["unknown", "scheduled", "none"]),
  examAt: z.string().max(16).refine((value) => {
    if (!value) return true;
    if (!/^2026-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
    const date = new Date(`${value}:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16) === value && value >= "2026-08-01" && value <= "2026-12-31T23:59";
  }, "Use a valid Fall 2026 exam date and time."),
  examSources: z.array(sourceSchema).max(30), syllabusSources: z.array(sourceSchema).max(30),
  syllabusText: z.string().max(60000), topics: z.array(topicSchema).max(80),
  confirmed: z.boolean(), missing: z.array(z.string().max(1000)).max(30),
  conflicts: z.array(z.string().max(1000)).max(30),
});
export const hoursSchema = z.number().min(0.5).max(9).multipleOf(0.5);
export const courseQuerySchema = z.object({
  code: z.string().trim().min(2).max(60),
  instructor: z.string().trim().min(1).max(160),
});
export const emailSchema = z.string().trim().toLowerCase().email().max(254)
  .refine((email) => email.endsWith("@berkeley.edu"), "Use your @berkeley.edu email address.");
