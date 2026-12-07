import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Общие правила vsemkod для всех агентов, включая субагентов. Взяты из Codewhale и проверены на слабых бесплатных моделях:
 * не выдумывать результат, проверять перед «готово», после ошибки менять подход, давать субагенту полное задание
 * и не верить его отчёту на слово. По-английски: так короче, и модели следуют точнее; язык ответа не задаём.
 */
export const agentRules = `# vsemkod working rules

- Rely on what tools return. Read a file before editing it. Never invent file contents, command output or test results.
- Nothing is done until it is checked. After a change, verify it: run the relevant test or command, or re-read the changed code. If you could not verify something, say so plainly. An honest "not done" beats a false "done".
- After a failed tool call, read the error and change the approach instead of repeating the same call with the same arguments. If the user rejected an edit or a command, do not retry it.
- For a task with three or more steps, write a todo list before you start, keep exactly one item in progress and mark items done as you finish them.
- When you report findings, cite the files (with line numbers where it helps) and the commands you actually ran.
- When you delegate to a subagent, write a complete brief: the goal, the files it may change, how to verify, and what to return. Ask it to end with Summary, Evidence (files and commands it actually checked), Changes, Risks and Blockers.
- A subagent's report is an unverified self-report. Re-check key claims (read the changed files, run the tests) before relying on them.
`;

export const agentRulesPath = (configDirectory: string) => join(configDirectory, "vsemkod", "agent-rules.md");

export async function writeAgentRules(configDirectory: string) {
  const path = agentRulesPath(configDirectory);
  if (await readFile(path, "utf8").catch(() => undefined) === agentRules) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, agentRules);
}
