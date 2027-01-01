import type { LlmProviderStatus, OllamaPullJob } from "../types";

export function activeOllamaPull(jobs: readonly OllamaPullJob[]) {
  return jobs.find(job => job.status === "queued" || job.status === "downloading") ?? null;
}

export function canStartOllamaPull(baseUrl: string, provider: Pick<LlmProviderStatus,"reachable"> | null, checking: boolean, busy: boolean, job: Pick<OllamaPullJob,"status"> | null) {
  return !!baseUrl && provider?.reachable === true && !checking && !busy && job?.status !== "queued" && job?.status !== "downloading";
}
