// Fetches public profile data from the GitHub GraphQL API and saves it to
// profile/data/github.json. With no GITHUB_TOKEN it prints a message and exits 0.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'data', 'github.json');

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('No GITHUB_TOKEN set. Nothing fetched. render.mjs will use sample data.');
  process.exit(0);
}

const config = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'));

const USER_QUERY = `
query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    login
    name
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, orderBy: { field: PUSHED_AT, direction: DESC }) {
      totalCount
      nodes {
        name
        nameWithOwner
        description
        url
        stargazerCount
        forkCount
        pushedAt
        primaryLanguage { name color }
        repositoryTopics(first: 20) { nodes { topic { name } } }
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalIssueContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays { date contributionCount weekday }
        }
      }
    }
  }
}`;

const REPO_QUERY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    name
    nameWithOwner
    description
    url
    stargazerCount
    forkCount
    pushedAt
    primaryLanguage { name color }
    repositoryTopics(first: 20) { nodes { topic { name } } }
    languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
      edges { size node { name color } }
    }
  }
}`;

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'ishatxt-profile-cards'
    },
    body: JSON.stringify({ query, variables })
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.errors) {
    const detail = json && json.errors ? json.errors.map((e) => e.message).join('; ') : `HTTP ${res.status}`;
    throw new Error(`GitHub GraphQL request failed: ${detail}`);
  }
  return json.data;
}

const to = new Date();
const from = new Date(to.getTime() - 365 * 24 * 60 * 60 * 1000);

const data = await gql(USER_QUERY, {
  login: config.username,
  from: from.toISOString(),
  to: to.toISOString()
});

const user = data.user;
if (!user) throw new Error(`GitHub user not found: ${config.username}`);

function mapRepo(r) {
  if (!r) return null;
  return {
    name: r.name,
    nameWithOwner: r.nameWithOwner,
    description: r.description || '',
    url: r.url,
    stars: r.stargazerCount,
    forks: r.forkCount,
    pushedAt: r.pushedAt,
    language: r.primaryLanguage ? r.primaryLanguage.name : null,
    languageColor: r.primaryLanguage ? r.primaryLanguage.color : null,
    topics: ((r.repositoryTopics && r.repositoryTopics.nodes) || []).map((n) => n.topic.name),
    languages: (((r.languages && r.languages.edges) || [])).map((e) => ({
      name: e.node.name,
      color: e.node.color,
      size: e.size
    }))
  };
}

const repos = user.repositories.nodes.map(mapRepo);

// Make sure every project listed in config is present, even if it is not in the first 100 repos.
const projectRepos = [];
for (const url of config.projects || []) {
  const match = /github\.com\/([^/]+)\/([^/#?]+)/.exec(url);
  const owner = match ? match[1] : config.username;
  const name = (match ? match[2] : url).replace(/\.git$/, '');
  let repo = repos.find((r) => r.nameWithOwner.toLowerCase() === `${owner}/${name}`.toLowerCase());
  if (!repo) {
    const single = await gql(REPO_QUERY, { owner, name });
    repo = mapRepo(single.repository);
  }
  if (repo) projectRepos.push(repo);
}

// Aggregate language sizes across all owned repositories.
const langMap = new Map();
for (const repo of repos) {
  for (const l of repo.languages) {
    const entry = langMap.get(l.name) || { name: l.name, color: l.color, size: 0 };
    entry.size += l.size;
    if (!entry.color && l.color) entry.color = l.color;
    langMap.set(l.name, entry);
  }
}
const langTotal = [...langMap.values()].reduce((sum, l) => sum + l.size, 0) || 1;
const sortedLangs = [...langMap.values()].sort((a, b) => b.size - a.size);
const topLangs = sortedLangs.slice(0, 6);
const restSize = sortedLangs.slice(6).reduce((sum, l) => sum + l.size, 0);
const languages = topLangs.map((l) => ({
  name: l.name,
  color: l.color || null,
  size: l.size,
  percent: Math.round((l.size / langTotal) * 10000) / 100
}));
if (restSize > 0) {
  languages.push({
    name: 'Other',
    color: null,
    size: restSize,
    percent: Math.round((restSize / langTotal) * 10000) / 100
  });
}

// Recent commit headlines for the project repositories (REST API).
const recentCommits = [];
for (const repo of projectRepos) {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo.nameWithOwner}/commits?per_page=15`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ishatxt-profile-cards'
      }
    });
    if (!res.ok) continue;
    const list = await res.json();
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      const date = c.commit && c.commit.committer ? c.commit.committer.date : null;
      const message = c.commit && c.commit.message ? c.commit.message.split('\n')[0] : '';
      if (date && message) recentCommits.push({ repo: repo.nameWithOwner, message, date, url: c.html_url });
    }
  } catch {
    // Commit headlines are only used as a fallback date source for the About card.
  }
}
recentCommits.sort((a, b) => (a.date < b.date ? 1 : -1));

const calendar = user.contributionsCollection.contributionCalendar;
const weeks = calendar.weeks.map((w) =>
  w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, weekday: d.weekday }))
);

const stars = repos.reduce((sum, r) => sum + (r.stars || 0), 0);

const out = {
  fetchedAt: new Date().toISOString(),
  username: user.login,
  profile: {
    login: user.login,
    name: user.name || '',
    followers: user.followers.totalCount
  },
  stats: {
    commits: user.contributionsCollection.totalCommitContributions,
    pullRequests: user.contributionsCollection.totalPullRequestContributions,
    pullRequestReviews: user.contributionsCollection.totalPullRequestReviewContributions,
    issues: user.contributionsCollection.totalIssueContributions,
    stars,
    repos: user.repositories.totalCount,
    followers: user.followers.totalCount
  },
  calendar: {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
    totalContributions: calendar.totalContributions,
    weeks
  },
  languages,
  repos,
  projects: projectRepos,
  recentCommits
};

await fs.mkdir(path.dirname(OUT), { recursive: true });
await fs.writeFile(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(`Saved ${OUT}`);
console.log(
  `commits=${out.stats.commits} prs=${out.stats.pullRequests} issues=${out.stats.issues} stars=${out.stats.stars} repos=${out.stats.repos} followers=${out.stats.followers}`
);
