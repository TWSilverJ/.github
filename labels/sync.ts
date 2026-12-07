/**
 * 依標籤定義檔，同步組織內各儲存庫的標籤。
 *
 * 預設只試跑，列出差異，不做任何變更；加上 --apply 才會套用。
 * 預設只新增、更新使用中的標籤；加上 --remove 才會處理停用的標籤。
 * 所有 API 都經 `gh api` 呼叫，使用執行者自己的 gh 登入，不讀取、不保存權杖。
 *
 * 以 Node.js 內建的型別剝除直接執行，只使用可剝除的 TypeScript 語法。用法見本儲存庫的 README。
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const MIN_NODE: readonly number[] = [26, 0, 0];
export const MIN_GH: readonly number[] = [2, 40, 0];
const DEFAULT_ORG = "TWSilverJ";
const DEFAULT_DEFINITION = join(
  dirname(fileURLToPath(import.meta.url)),
  "labels.json",
);

// ---------------------------------------------------------------------------
// 定義檔
// ---------------------------------------------------------------------------

export class DefinitionError extends Error {}

export interface ActiveLabel {
  name: string;
  color: string;
  description: string;
  aliases: string[];
}

export interface RetiredLabel {
  name: string;
  conversion: "issue-type" | "delete";
  issueType?: string;
}

export interface Definition {
  active: ActiveLabel[];
  retired: RetiredLabel[];
}

/** GitHub 的標籤名稱不分大小寫。 */
export function key(name: string): string {
  return name.toLowerCase();
}

export function loadDefinition(path: string): Definition {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DefinitionError(
      `無法讀取定義檔 ${path}：${(error as Error).message}`,
    );
  }
  return parseDefinition(data);
}

export function parseDefinition(data: unknown): Definition {
  const labels = (data as { labels?: unknown })?.labels;
  if (!Array.isArray(labels)) {
    throw new DefinitionError("定義檔必須是包含 labels 陣列的物件。");
  }

  const active: ActiveLabel[] = [];
  const retired: RetiredLabel[] = [];
  const seen = new Map<string, string>();

  const claim = (name: unknown, owner: string): void => {
    if (typeof name !== "string" || name.trim() === "") {
      throw new DefinitionError(`${owner}：名稱不可為空。`);
    }
    const existing = seen.get(key(name));
    if (existing !== undefined) {
      throw new DefinitionError(
        `名稱「${name}」重複（${existing}、${owner}）。`,
      );
    }
    seen.set(key(name), owner);
  };

  labels.forEach((item: Record<string, unknown>, index: number) => {
    const where = `labels[${index}]`;
    if (typeof item !== "object" || item === null) {
      throw new DefinitionError(`${where} 必須是物件。`);
    }
    const name = item.name as string;
    if (item.status === "active") {
      const color = String(item.color ?? "");
      if (!/^[0-9a-fA-F]{6}$/.test(color)) {
        throw new DefinitionError(
          `${where}（${name}）：color 必須是 6 位十六進位色碼。`,
        );
      }
      if (typeof item.description !== "string") {
        throw new DefinitionError(
          `${where}（${name}）：使用中的標籤必須有 description。`,
        );
      }
      const aliases = item.aliases ?? [];
      if (!Array.isArray(aliases)) {
        throw new DefinitionError(`${where}（${name}）：aliases 必須是陣列。`);
      }
      claim(name, where);
      for (const alias of aliases) claim(alias, `${where} 的別名`);
      active.push({
        name,
        color: color.toLowerCase(),
        description: item.description,
        aliases,
      });
    } else if (item.status === "retired") {
      if (item.conversion === "issue-type") {
        if (
          typeof item.issueType !== "string" ||
          item.issueType.trim() === ""
        ) {
          throw new DefinitionError(
            `${where}（${name}）：轉屬性後刪除必須指定 issueType。`,
          );
        }
        claim(name, where);
        retired.push({
          name,
          conversion: "issue-type",
          issueType: item.issueType,
        });
      } else if (item.conversion === "delete") {
        claim(name, where);
        retired.push({ name, conversion: "delete" });
      } else {
        throw new DefinitionError(
          `${where}（${name}）：conversion 必須是 issue-type 或 delete。`,
        );
      }
    } else {
      throw new DefinitionError(
        `${where}（${name}）：status 必須是 active 或 retired。`,
      );
    }
  });

  return { active, retired };
}

// ---------------------------------------------------------------------------
// GitHub（經 gh api）
// ---------------------------------------------------------------------------

export class GhError extends Error {
  status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

function runGh(args: string[]): string {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new GhError(
      `找不到 gh，請先安裝 GitHub CLI 並登入：${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout).trim();
    const match = /\(HTTP (\d{3})\)/.exec(message);
    throw new GhError(message, match ? Number(match[1]) : undefined);
  }
  return result.stdout;
}

export function compareVersion(
  a: readonly number[],
  b: readonly number[],
): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function checkGhVersion(): void {
  const output = runGh(["--version"]);
  const match = /gh version (\d+)\.(\d+)\.(\d+)/.exec(output);
  if (!match) throw new GhError(`無法判斷 gh 的版本：${output.trim()}`);
  const version = match.slice(1).map(Number);
  if (compareVersion(version, MIN_GH) < 0) {
    throw new GhError(
      `需要 gh ${MIN_GH.join(".")} 以上，目前是 ${version.join(".")}。`,
    );
  }
}

/** 只透過 gh api 呼叫 REST API。 */
export interface GitHubApi {
  get(path: string): unknown;
  getAll(path: string): any[];
  call(method: string, path: string, fields?: Record<string, string>): void;
}

export class GhCli implements GitHubApi {
  get(path: string): unknown {
    const output = runGh([
      "api",
      "-H",
      "Accept: application/vnd.github+json",
      path,
    ]);
    return output.trim() ? JSON.parse(output) : null;
  }

  /** 逐頁讀取，避免 --paginate 在部分環境只回第一頁。 */
  getAll(path: string): any[] {
    const items: any[] = [];
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; ; page++) {
      const batch = this.get(`${path}${separator}per_page=100&page=${page}`) as
        | any[]
        | null;
      if (!batch || batch.length === 0) return items;
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  call(
    method: string,
    path: string,
    fields: Record<string, string> = {},
  ): void {
    const args = [
      "api",
      "-X",
      method,
      "-H",
      "Accept: application/vnd.github+json",
      path,
    ];
    for (const [name, value] of Object.entries(fields))
      args.push("-f", `${name}=${value}`);
    runGh(args);
  }
}

const encode = (name: string): string => encodeURIComponent(name);
const labelPath = (repo: string, name: string): string =>
  `repos/${repo}/labels/${encode(name)}`;

function listOrgRepos(github: GitHubApi, org: string): string[] {
  return github
    .getAll(`orgs/${org}/repos?type=all`)
    .filter((repo) => !repo.archived)
    .map((repo) => repo.full_name as string)
    .sort();
}

/** 貼有標籤的議題與 PR，含已關閉。 */
function listLabeledItems(
  github: GitHubApi,
  repo: string,
  name: string,
): any[] {
  return github.getAll(`repos/${repo}/issues?state=all&labels=${encode(name)}`);
}

function listOrgIssueTypes(github: GitHubApi, org: string): Set<string> | null {
  try {
    const types =
      (github.get(`orgs/${org}/issue-types`) as { name: string }[] | null) ??
      [];
    return new Set(types.map((type) => type.name));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 規劃
// ---------------------------------------------------------------------------

export type ActionKind =
  | "create"
  | "update"
  | "rename"
  | "set-type"
  | "delete"
  | "skip"
  | "conflict";

export interface Action {
  kind: ActionKind;
  label: string;
  detail?: string;
  newName?: string;
  color?: string;
  description?: string;
  number?: number;
  issueType?: string;
}

export interface RepoPlan {
  repo: string;
  actions: Action[];
}

export interface ExistingLabel {
  name: string;
  color?: string;
  description?: string | null;
}

export interface LabeledItem {
  number: number;
  type?: { name: string } | null;
  pull_request?: unknown;
}

const CHANGE_KINDS: ActionKind[] = [
  "create",
  "update",
  "rename",
  "set-type",
  "delete",
];
const APPLY_ORDER: ActionKind[] = [
  "rename",
  "update",
  "create",
  "set-type",
  "delete",
];

const isPr = (item: LabeledItem): boolean => item.pull_request !== undefined;

function countText(items: LabeledItem[]): string {
  const prs = items.filter(isPr).length;
  return `議題 ${items.length - prs}、PR ${prs}`;
}

export function planRepo(
  repo: string,
  definition: Definition,
  existing: ExistingLabel[],
  labeledItems: (name: string) => LabeledItem[],
  remove: boolean,
): RepoPlan {
  const actions: Action[] = [];
  const labels = new Map(existing.map((label) => [key(label.name), label]));

  for (const wanted of definition.active) {
    const current = labels.get(key(wanted.name));
    const presentAliases = wanted.aliases
      .map((alias) => labels.get(key(alias)))
      .filter((label): label is ExistingLabel => label !== undefined);
    const target = {
      newName: wanted.name,
      color: wanted.color,
      description: wanted.description,
    };

    if (current) {
      for (const alias of presentAliases) {
        actions.push({
          kind: "conflict",
          label: alias.name,
          detail: `與「${wanted.name}」同時存在，無法自動合併，請依議題說明手動遷移`,
        });
      }
      const changes: string[] = [];
      if (current.name !== wanted.name)
        changes.push(`名稱 ${current.name} → ${wanted.name}`);
      if ((current.color ?? "").toLowerCase() !== wanted.color) {
        changes.push(`顏色 ${current.color} → ${wanted.color}`);
      }
      if ((current.description ?? "") !== wanted.description)
        changes.push("說明");
      if (changes.length > 0) {
        actions.push({
          kind: "update",
          label: current.name,
          detail: changes.join("、"),
          ...target,
        });
      }
      continue;
    }

    if (presentAliases.length > 0) {
      const [source, ...others] = presentAliases;
      actions.push({
        kind: "rename",
        label: source.name,
        detail: countText(labeledItems(source.name)),
        ...target,
      });
      for (const alias of others) {
        actions.push({
          kind: "conflict",
          label: alias.name,
          detail: `與「${source.name}」都是「${wanted.name}」的別名，無法自動合併，請手動遷移`,
        });
      }
      continue;
    }

    actions.push({ kind: "create", label: wanted.name, ...target });
  }

  for (const old of definition.retired) {
    const current = labels.get(key(old.name));
    if (!current) continue;
    const items = labeledItems(current.name);
    if (!remove) {
      actions.push({
        kind: "skip",
        label: current.name,
        detail: `停用，${countText(items)}；加上 --remove 才處理`,
      });
      continue;
    }

    let detail = countText(items);
    if (old.conversion === "issue-type") {
      const issues = items.filter((item) => !isPr(item));
      const pending = issues
        .filter((item) => !item.type)
        .sort((a, b) => a.number - b.number);
      for (const item of pending) {
        actions.push({
          kind: "set-type",
          label: current.name,
          detail: `#${item.number} → ${old.issueType}`,
          number: item.number,
          issueType: old.issueType,
        });
      }
      detail += `；設定類型 ${pending.length}、已有類型不覆蓋 ${issues.length - pending.length}`;
    }
    actions.push({ kind: "delete", label: current.name, detail });
  }

  return { repo, actions };
}

// ---------------------------------------------------------------------------
// 輸出與套用
// ---------------------------------------------------------------------------

export const KIND_TEXT: Record<ActionKind, string> = {
  create: "新增",
  update: "更新",
  rename: "改名",
  "set-type": "設定類型",
  delete: "刪除",
  skip: "略過",
  conflict: "衝突",
};

export function describe(action: Action): string {
  let text = `  ${KIND_TEXT[action.kind]}　${action.label}`;
  if (action.kind === "rename") text += ` → ${action.newName}`;
  if (action.detail) text += `（${action.detail}）`;
  return text;
}

function printPlan(plan: RepoPlan): void {
  console.log(`\n== ${plan.repo} ==`);
  if (plan.actions.length === 0) {
    console.log("  無差異");
    return;
  }
  for (const action of plan.actions) console.log(describe(action));
}

/** 依改名、更新、新增、設定類型、刪除的順序套用。回傳錯誤訊息。 */
export function applyPlan(github: GitHubApi, plan: RepoPlan): string[] {
  const errors: string[] = [];
  const failedType = new Set<string>();
  for (const kind of APPLY_ORDER) {
    for (const action of plan.actions.filter((item) => item.kind === kind)) {
      if (kind === "delete" && failedType.has(key(action.label))) {
        errors.push(
          `${plan.repo}：「${action.label}」有議題設定類型失敗，未刪除。`,
        );
        continue;
      }
      try {
        if (kind === "rename" || kind === "update") {
          github.call("PATCH", labelPath(plan.repo, action.label), {
            new_name: action.newName ?? action.label,
            color: action.color ?? "",
            description: action.description ?? "",
          });
        } else if (kind === "create") {
          github.call("POST", `repos/${plan.repo}/labels`, {
            name: action.label,
            color: action.color ?? "",
            description: action.description ?? "",
          });
        } else if (kind === "set-type") {
          github.call("PATCH", `repos/${plan.repo}/issues/${action.number}`, {
            type: action.issueType ?? "",
          });
        } else if (kind === "delete") {
          github.call("DELETE", labelPath(plan.repo, action.label));
        }
      } catch (error) {
        if (kind === "set-type") failedType.add(key(action.label));
        errors.push(
          `${plan.repo}：${KIND_TEXT[kind]}「${action.label}」失敗：${(error as Error).message}`,
        );
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// 主程式
// ---------------------------------------------------------------------------

const USAGE = `用法：node labels/sync.ts [選項]

依標籤定義檔同步各儲存庫的標籤。預設只試跑，不做任何變更。

選項：
  --org <組織>            同步組織內所有未封存的儲存庫（預設 ${DEFAULT_ORG}）
  --repo <擁有者/名稱>    只同步指定的儲存庫，可重複指定，不能與 --org 同時使用
  --definition <檔案>     標籤定義檔（預設為同一資料夾的 labels.json）
  --remove                處理定義檔中標示為停用的標籤：轉屬性後刪除，或直接刪除
  --apply                 正式套用。未加上時只試跑，列出差異
  -h, --help              顯示說明`;

export function main(argv: string[], github: GitHubApi = new GhCli()): number {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        org: { type: "string" },
        repo: { type: "string", multiple: true },
        definition: { type: "string" },
        remove: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(`錯誤：${(error as Error).message}\n\n${USAGE}`);
    return 1;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.org && values.repo) {
    console.error("錯誤：--org 與 --repo 不能同時使用。");
    return 1;
  }

  const nodeVersion = process.versions.node.split(".").map(Number);
  if (compareVersion(nodeVersion, MIN_NODE) < 0) {
    console.error(
      `錯誤：需要 Node.js ${MIN_NODE[0]} 以上，目前是 ${process.versions.node}。`,
    );
    return 1;
  }

  let definition: Definition;
  try {
    definition = loadDefinition(
      resolve(values.definition ?? DEFAULT_DEFINITION),
    );
    checkGhVersion();
  } catch (error) {
    console.error(`錯誤：${(error as Error).message}`);
    return 1;
  }

  const org = values.org ?? DEFAULT_ORG;
  let repos: string[];
  try {
    repos = values.repo ?? listOrgRepos(github, org);
  } catch (error) {
    console.error(
      `錯誤：無法取得 ${org} 的儲存庫：${(error as Error).message}`,
    );
    return 1;
  }

  const mode = values.apply ? "正式套用" : "試跑（不做任何變更）";
  const scope = values.remove
    ? "使用中與停用的標籤"
    : "只新增、更新使用中的標籤";
  console.log(`模式：${mode}；範圍：${scope}；儲存庫 ${repos.length} 個`);

  if (values.remove) {
    const wanted = new Set(
      definition.retired.flatMap((old) =>
        old.issueType ? [old.issueType] : [],
      ),
    );
    for (const owner of [
      ...new Set(repos.map((repo) => repo.split("/")[0])),
    ].sort()) {
      const available = listOrgIssueTypes(github, owner);
      if (available === null) {
        console.log(`注意：無法讀取 ${owner} 的議題類型，略過檢查。`);
        continue;
      }
      const missing = [...wanted].filter((type) => !available.has(type)).sort();
      if (missing.length > 0) {
        console.error(`錯誤：${owner} 沒有議題類型 ${missing.join("、")}。`);
        return 1;
      }
    }
  }

  const errors: string[] = [];
  const totals = new Map<ActionKind, number>();
  for (const repo of repos) {
    let plan: RepoPlan;
    try {
      plan = planRepo(
        repo,
        definition,
        github.getAll(`repos/${repo}/labels`),
        (name) => listLabeledItems(github, repo, name),
        values.remove,
      );
    } catch (error) {
      errors.push(`${repo}：無法讀取：${(error as Error).message}`);
      continue;
    }
    printPlan(plan);
    for (const action of plan.actions)
      totals.set(action.kind, (totals.get(action.kind) ?? 0) + 1);
    if (
      values.apply &&
      plan.actions.some((action) => CHANGE_KINDS.includes(action.kind))
    ) {
      errors.push(...applyPlan(github, plan));
    }
  }

  const summary = (Object.keys(KIND_TEXT) as ActionKind[])
    .filter((kind) => totals.get(kind))
    .map((kind) => `${KIND_TEXT[kind]} ${totals.get(kind)}`)
    .join("、");
  console.log(`\n合計：${summary || "無差異"}`);
  if (!values.apply && CHANGE_KINDS.some((kind) => totals.get(kind))) {
    console.log("這是試跑結果，確認後加上 --apply 套用。");
  }
  for (const message of errors) console.error(`錯誤：${message}`);
  if (errors.length > 0) return 1;
  return totals.get("conflict") ? 2 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
