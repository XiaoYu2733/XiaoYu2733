import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const owner = process.env.INPUT_GITHUB_USER_NAME || process.env.GITHUB_REPOSITORY_OWNER;
const profileToken = process.env.PROFILE_TOKEN || "";
delete process.env.PROFILE_TOKEN;

const nativeFetch = globalThis.fetch.bind(globalThis);

async function githubJson(url, token, init = {}) {
  const res = await nativeFetch(url, {
    ...init,
    headers: {
      "Accept": "application/vnd.github+json",
      "User-Agent": "profile-contribution-snake",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${url}`);
  return res.json();
}

async function fetchPrivateCommits(since, until) {
  const counts = new Map();
  if (!owner || !profileToken) return counts;
  let repos = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await githubJson(
      `https://api.github.com/user/repos?per_page=100&page=${page}&visibility=private&affiliation=owner,collaborator,organization_member&sort=updated`,
      profileToken,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  for (const repo of repos) {
    if (!repo || repo.fork || !repo.full_name || !repo.default_branch) continue;
    let url = `https://api.github.com/repos/${repo.full_name}/commits?author=${encodeURIComponent(owner)}`
      + `&sha=${encodeURIComponent(repo.default_branch)}`
      + `&since=${encodeURIComponent(since + "T00:00:00Z")}`
      + `&until=${encodeURIComponent(until + "T23:59:59Z")}`
      + `&per_page=100`;
    while (url) {
      const res = await nativeFetch(url, {
        headers: {
          "Accept": "application/vnd.github+json",
          "User-Agent": "profile-contribution-snake",
          Authorization: `Bearer ${profileToken}`,
        },
      });
      if (!res.ok) {
        console.warn(`skip ${repo.full_name}: HTTP ${res.status}`);
        break;
      }
      const commits = await res.json();
      if (!Array.isArray(commits) || commits.length === 0) break;
      for (const commit of commits) {
        const date = commit?.commit?.author?.date?.slice(0, 10)
          || commit?.commit?.committer?.date?.slice(0, 10);
        if (!date) continue;
        counts.set(date, (counts.get(date) || 0) + 1);
      }
      const link = res.headers.get("link") || "";
      const next = link.split(",").find((part) => part.includes('rel="next"'));
      url = next ? next.split(";")[0].trim().replace(/^</, "").replace(/>$/, "") : null;
    }
  }
  return counts;
}

function applyPrivateContributions(calendar, privateCounts) {
  const days = [];
  for (const week of calendar.weeks || []) {
    for (const day of week.contributionDays || []) {
      if (privateCounts.has(day.date)) {
        day.contributionCount = (day.contributionCount || 0) + privateCounts.get(day.date);
      }
      days.push(day);
    }
  }
  let max = 0;
  for (const day of days) {
    if (day.contributionCount > max) max = day.contributionCount;
  }
  const step = max / 4;
  for (const day of days) {
    const count = day.contributionCount || 0;
    if (count <= 0) {
      day.contributionCount = 0;
      day.contributionLevel = "NONE";
    } else {
      const level = Math.min(4, Math.max(1, Math.ceil(count / step)));
      day.contributionLevel = ["NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"][level];
    }
  }
}

globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (!target.includes("api.github.com/graphql")) {
    return nativeFetch(url, init);
  }
  const response = await nativeFetch(url, init);
  if (!profileToken) return response;
  try {
    const payload = await response.clone().json();
    const calendar = payload?.data?.user?.contributionsCollection?.contributionCalendar;
    if (!calendar?.weeks?.length) return response;
    const dates = calendar.weeks
      .flatMap((week) => week.contributionDays || [])
      .map((day) => day.date)
      .filter(Boolean)
      .sort();
    if (dates.length === 0) return response;
    const privateCounts = await fetchPrivateCommits(dates[0], dates[dates.length - 1]);
    applyPrivateContributions(calendar, privateCounts);
    return new Response(JSON.stringify(payload), {
      status: response.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.warn(`private contributions unavailable: ${error.message}`);
    return response;
  }
};

const bundlePath = process.argv[2];
if (!bundlePath) throw new Error("missing snake bundle path");
if (!fs.existsSync(bundlePath)) throw new Error(`snake bundle not found: ${bundlePath}`);

// 让内置脚本使用工作目录定位输出文件
process.chdir(process.env.GITHUB_WORKSPACE || process.cwd());
await import(pathToFileURL(path.resolve(bundlePath)).href);
