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

/** Extension point: add a job filter without touching the scan. */
export interface Plugin {
  name: string;
  /** Return a reason to skip the job, or null to keep it. */
  filterJob?(job: Job): Promise<string | null> | string | null;
}
