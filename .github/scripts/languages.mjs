import { writeFileSync } from "node:fs";

const owner = process.argv[2] || process.env.GITHUB_REPOSITORY_OWNER;
const token = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN || "";
if (!owner) throw new Error("missing repository owner");

async function request(path, useAuth) {
  const headers = {
    "User-Agent": "profile-languages-card",
    "Accept": "application/vnd.github+json",
  };
  if (useAuth && token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) {
    const error = new Error(`GitHub API ${res.status}: ${path}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

async function requestWithFallback(path) {
  let firstError = null;
  if (token) {
    try {
      return await request(path, true);
    } catch (error) {
      firstError = error;
      if (![401, 403, 404].includes(error.status)) throw error;
    }
  }
  try {
    return await request(path, false);
  } catch (error) {
    throw firstError || error;
  }
}

async function contributedTo(repo) {
  try {
    const commits = await request(
      `/repos/${repo.full_name}/commits?author=${encodeURIComponent(owner)}`
        + `&sha=${encodeURIComponent(repo.default_branch || "HEAD")}&per_page=1`,
      true,
    );
    return Array.isArray(commits) && commits.length > 0;
  } catch (error) {
    return false;
  }
}

async function fetchRepos() {
  let repos = [];
  if (token) {
    try {
      const accessible = [];
      for (let page = 1; page <= 10; page++) {
        const batch = await request(
          `/user/repos?per_page=100&page=${page}&visibility=all`
            + `&affiliation=owner,collaborator,organization_member&sort=updated`,
          true,
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        accessible.push(...batch);
        if (batch.length < 100) break;
      }
      for (const repo of accessible) {
        if (!repo || !repo.full_name) continue;
        const repoOwner = (repo.owner && repo.owner.login) || "";
        if (repoOwner.toLowerCase() === owner.toLowerCase()) {
          repos.push(repo);
        } else if (repo.private && await contributedTo(repo)) {
          repos.push(repo);
        }
      }
    } catch (error) {
      if (![401, 403, 404].includes(error.status)) throw error;
    }
  }
  const hasOwn = repos.some(
    (repo) => repo && repo.name && repo.name.toLowerCase() !== owner.toLowerCase(),
  );
  if (!hasOwn) {
    try {
      const publicRepos = [];
      for (let page = 1; page <= 10; page++) {
        const batch = await request(
          `/users/${encodeURIComponent(owner)}/repos?per_page=100&page=${page}&type=owner&sort=updated`,
          false,
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        publicRepos.push(...batch);
        if (batch.length < 100) break;
      }
      if (publicRepos.length > 0) repos = publicRepos;
    } catch (error) {
      if (repos.length === 0) throw error;
    }
  }
  return repos;
}

const COLORS = {
  Kotlin: "#A97BFF",
  Java: "#b07219",
  C: "#555555",
  "C++": "#f34b7d",
  "C#": "#178600",
  Assembly: "#6E4C13",
  CMake: "#DA3434",
  Makefile: "#427819",
  AIDL: "#34C759",
  Shell: "#89e051",
  JavaScript: "#f1e05a",
  TypeScript: "#3178c6",
  Python: "#3572A5",
  Go: "#00ADD8",
  Swift: "#F05138",
  Dart: "#00B4AB",
  HTML: "#e34c26",
  CSS: "#563d7c",
  Ruby: "#701516",
  PHP: "#4F5D95",
};
const FALLBACK_COLORS = [
  "#0969da", "#8250df", "#bf3989", "#1a7f37", "#9a6700",
  "#cf222e", "#57606a", "#e16f24",
];

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const repos = await fetchRepos();
const totals = new Map();
for (const repo of repos) {
  if (!repo || !repo.full_name) continue;
  if (repo.name.toLowerCase() === owner.toLowerCase()) continue;
  let languages;
  try {
    languages = await requestWithFallback(`/repos/${repo.full_name}/languages`);
  } catch (error) {
    console.warn(`skip ${repo.full_name}: ${error.message}`);
    continue;
  }
  if (!languages || typeof languages !== "object") continue;
  for (const [language, bytes] of Object.entries(languages)) {
    const count = Number(bytes);
    if (!Number.isFinite(count) || count <= 0) continue;
    totals.set(language, (totals.get(language) || 0) + count);
  }
}

const allBytes = [...totals.values()].reduce((sum, value) => sum + value, 0);
if (allBytes <= 0) throw new Error("no public language data found");

const languages = [...totals.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 8)
  .map(([name, bytes], index) => ({
    name,
    bytes,
    percent: (bytes / allBytes) * 100,
    color: COLORS[name] || FALLBACK_COLORS[index % FALLBACK_COLORS.length],
  }));

const width = 440;
const rowHeight = 28;
const top = 56;
const height = top + languages.length * rowHeight + 14;
const barWidth = width - 40;

const rows = languages.map((language, index) => {
  const y = top + index * rowHeight;
  const percentText = `${language.percent.toFixed(1)}%`;
  const fillWidth = Math.max(4, (barWidth * language.percent) / 100);
  return `    <g transform="translate(0, ${y})">
      <text x="20" y="10" class="name">${escapeXml(language.name)}</text>
      <text x="${width - 20}" y="10" text-anchor="end" class="percent">${percentText}</text>
      <rect x="20" y="16" width="${barWidth}" height="6" rx="3" fill="#eaeef2"/>
      <rect x="20" y="16" width="${fillWidth.toFixed(1)}" height="6" rx="3" fill="${language.color}"/>
    </g>`;
}).join("\n");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Most Used Languages">
  <style>
    .title { font: 600 16px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: #24292f; }
    .name { font: 500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: #24292f; }
    .percent { font: 500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: #57606a; }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="8" fill="#ffffff" stroke="#d0d7de"/>
  <text x="20" y="34" class="title">Most Used Languages</text>
${rows}
</svg>
`;

writeFileSync("github-metrics-languages.svg", svg, "utf8");
console.log(`wrote github-metrics-languages.svg (${languages.map((item) => `${item.name} ${item.percent.toFixed(1)}%`).join(", ")})`);
