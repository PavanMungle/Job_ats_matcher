/**
 * ATS-style matching: which skills does a job description ask for, and how many of them are in YOUR resume?
 * The vocabulary below is every skill we look for (with the other ways it is written). Which ones are in your
 * resume is the list `match.resumeSkills` in config/config.json (defaults to DEFAULT_RESUME_SKILLS below).
 */
const V: Record<string, string[]> = {
  selenium: ['selenium', 'webdriver'], playwright: ['playwright'], cypress: ['cypress'], puppeteer: ['puppeteer'], webdriverio: ['webdriverio', 'wdio'],
  appium: ['appium'], testcafe: ['testcafe'], 'robot framework': ['robot framework'],
  java: ['java'], python: ['python'], javascript: ['javascript', 'js', 'node.js', 'nodejs'], typescript: ['typescript', 'ts'], 'c#': ['c#', 'csharp'], '.net': ['.net', 'dotnet'],
  ruby: ['ruby'], golang: ['golang'], kotlin: ['kotlin'], scala: ['scala'], php: ['php'],
  sql: ['sql'], mysql: ['mysql'], postgresql: ['postgresql', 'postgres'], oracle: ['oracle'], mongodb: ['mongodb'], nosql: ['nosql'],
  aws: ['aws', 'amazon web services', 's3'], azure: ['azure'], gcp: ['gcp', 'google cloud'], docker: ['docker'], kubernetes: ['kubernetes', 'k8s'],
  jenkins: ['jenkins'], 'github actions': ['github actions'], 'gitlab ci': ['gitlab ci', 'gitlab-ci'], 'azure devops': ['azure devops', 'ado'], circleci: ['circleci'],
  git: ['git', 'github', 'gitlab', 'bitbucket'], jira: ['jira'], 'ci/cd': ['ci/cd', 'ci-cd', 'ci cd', 'cicd', 'continuous integration', 'continuous delivery', 'continuous deployment'],
  agile: ['agile', 'scrum', 'kanban', 'sprint'],
  'rest api': ['rest api', 'rest apis', 'restful', 'rest services', 'web services', 'http api'], 'api testing': ['api testing', 'api automation', 'api tests', 'api validation'],
  postman: ['postman'], 'rest assured': ['rest assured', 'restassured', 'rest-assured'], soapui: ['soapui', 'soap ui', 'soap'], graphql: ['graphql'],
  testng: ['testng'], junit: ['junit'], pytest: ['pytest'], nunit: ['nunit'], mocha: ['mocha'], jest: ['jest'],
  cucumber: ['cucumber', 'gherkin'], bdd: ['bdd', 'behavior driven', 'behaviour driven'], tdd: ['tdd', 'test driven'],
  'page object model': ['page object', 'pom'], 'test automation': ['test automation', 'automation testing', 'automated testing', 'automation framework', 'test automation framework', 'ui automation'],
  'test framework': ['test framework', 'automation framework', 'framework development', 'framework design'],
  'regression testing': ['regression'], 'functional testing': ['functional testing', 'functional test'], 'integration testing': ['integration testing', 'integration test'],
  'end-to-end testing': ['end-to-end', 'end to end', 'e2e'], 'performance testing': ['performance testing', 'performance test'], jmeter: ['jmeter'], 'load testing': ['load testing', 'load test', 'k6', 'gatling', 'locust'],
  'security testing': ['security testing', 'penetration testing'], 'mobile testing': ['mobile testing', 'mobile automation', 'android', 'ios'], 'cross-browser testing': ['cross-browser', 'cross browser'],
  'test planning': ['test plan', 'test planning', 'test strategy', 'test design', 'test cases', 'test scenarios'], 'defect tracking': ['defect', 'bug tracking', 'bug report'],
  'root cause analysis': ['root cause', 'rca', 'troubleshooting', 'debugging'], 'exploratory testing': ['exploratory'], 'manual testing': ['manual testing', 'manual test'],
  'accessibility testing': ['accessibility', 'wcag'], 'data validation': ['data validation', 'data quality', 'data integrity', 'etl testing', 'etl', 'data warehouse', 'database testing'],
  'power bi': ['power bi', 'powerbi'], tableau: ['tableau'], kafka: ['kafka'], microservices: ['microservices', 'microservice'], linux: ['linux', 'unix', 'bash', 'shell scripting'],
  'ai tools': ['copilot', 'claude', 'openai', 'chatgpt', 'llm', 'generative ai', 'genai', 'gen ai', 'ai-assisted', 'ai assisted', 'prompt engineering'], rag: ['rag', 'retrieval augmented', 'retrieval-augmented'],
  browserstack: ['browserstack', 'sauce labs', 'saucelabs', 'lambdatest'], 'risk-based testing': ['risk-based', 'risk based'], 'release readiness': ['release readiness', 'release validation', 'uat'],
};

/** Default resume skills (a QA automation resume). Set `match.resumeSkills` in config/config.json to the skills on yours. */
export const DEFAULT_RESUME_SKILLS = [
  'playwright', 'typescript', 'javascript', 'python', 'sql', 'mysql', 'postgresql', 'aws', 'page object model', 'cross-browser testing',
  'rest api', 'api testing', 'postman', 'jenkins', 'github actions', 'git', 'jira', 'ci/cd', 'agile', 'test automation', 'test framework',
  'regression testing', 'functional testing', 'integration testing', 'end-to-end testing', 'test planning', 'defect tracking', 'root cause analysis',
  'exploratory testing', 'data validation', 'power bi', 'ai tools', 'rag', 'risk-based testing', 'release readiness',
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RES = Object.entries(V).map(([name, al]) => ({ name, re: new RegExp(`(^|[^a-z0-9+#])(${al.map(esc).join('|')})(?![a-z0-9+#])`, 'i') }));

export interface AtsResult { score: number; matched: string[]; missing: string[]; mentioned: number }

/** Which known skills the text mentions, split into the ones in your resume and the ones missing from it. */
export function atsScore(text: string, resumeSkills: string[] = DEFAULT_RESUME_SKILLS): AtsResult {
  const have = new Set(resumeSkills.map((s) => s.toLowerCase()));
  const found = RES.filter((r) => r.re.test(text)).map((r) => r.name);
  const matched = found.filter((n) => have.has(n));
  const missing = found.filter((n) => !have.has(n));
  const score = found.length ? Math.round((100 * matched.length) / found.length) : 0;
  return { score, matched, missing, mentioned: found.length };
}
