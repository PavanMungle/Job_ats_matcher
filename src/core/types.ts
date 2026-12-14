export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  description?: string;
  /** Text of the job's header area (location, pay chip, work type) - used to find a salary range. */
  header?: string;
}

export type Outcome = 'applied' | 'dry-run' | 'skipped' | 'failed';

export interface ApplicationRecord extends Job {
  outcome: Outcome;
  reason?: string;
  at: string;
  /** Where the application was made: the company website page (not LinkedIn). */
  siteUrl?: string;
  /** Every form question this job asked and the answer filled in (null = left blank / unanswered). */
  qa?: { question: string; answer: string | null }[];
}

/** Extension point: add new behaviour without touching the runner. */
export interface Plugin {
  name: string;
  /** Return a rejection reason to skip the job, or null to allow it. */
  filterJob?(job: Job): Promise<string | null> | string | null;
  onResult?(record: ApplicationRecord): Promise<void> | void;
}

