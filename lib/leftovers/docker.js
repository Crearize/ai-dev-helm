'use strict';

/**
 * The containers, networks, volumes and images earlier work left behind (3.11.0, #267). Whose they are is read from
 * the labels the harness has its users add (ai-dev-helm.worktree, ai-dev-helm.branch), else from the folder a compose
 * container was started in. Compose writes that folder on containers only, so the rest of a project follows its
 * containers - when every one of them is of the same worktree. A project's name alone decides nothing.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { samePath, isInside } = require('./files');

const WORKTREE = 'ai-dev-helm.worktree';
const BRANCH = 'ai-dev-helm.branch';
const DISPOSABLE = 'ai-dev-helm.disposable';
const PROJECT = 'com.docker.compose.project';
const FOLDER = 'com.docker.compose.project.working_dir';
const LABEL = { container: 'コンテナ', network: 'ネットワーク', volume: 'ボリューム', image: 'イメージ' };

function runDocker(args) {
  const run = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 256 * 1024 * 1024 });
  return { status: run.status, stdout: run.stdout || '', stderr: (run.stderr || '').trim(), missing: Boolean(run.error && run.error.code === 'ENOENT') };
}

/** Why Docker is not looked at, or null. A Docker of another machine is never touched, a stopped one never started. */
function whyNot(docker) {
  const host = process.env.DOCKER_HOST || docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).stdout.trim();
  if (host && !/^(unix|npipe):/.test(host)) return `別のマシンの Docker につながっている（${host.split(':')[0]}）`;
  const version = docker(['version', '--format', '{{.Server.Version}}']);
  if (version.missing) return 'docker コマンドが無い';
  return version.status === 0 && version.stdout.trim() ? null : 'Docker が動いていない';
}

/** A folder as another system wrote it (WSL and Windows share one Docker). */
function localPath(written) {
  if (process.platform === 'win32') return written.replace(/^(?:\/run\/desktop\/mnt\/host|\/mnt|\/host_mnt)\/([a-zA-Z])(?=\/|$)/, '$1:');
  const windows = /^([a-zA-Z]):[\\/](.*)$/.exec(written);
  return windows ? `/mnt/${windows[1].toLowerCase()}/${windows[2].replace(/\\/g, '/')}` : written;
}

function inspectAll(docker, type, list) {
  const ids = [...new Set(docker(list).stdout.split(/\s+/).filter(Boolean))];
  const found = [];
  for (let i = 0; i < ids.length; i += 100) {
    // One that has gone in between makes the command fail and is missing from the output.
    try { found.push(...JSON.parse(docker([type, 'inspect', ...ids.slice(i, i + 100)]).stdout)); } catch { /* none left */ }
  }
  return found;
}

/**
 * @param {object} context from collect.js: repo, work, named, now, day, workState
 * @returns {{ why: string|null, items: object[] }}
 */
function collectDocker({ repo, work, named, now, day, workState, docker = runDocker }) {
  const why = whyNot(docker);
  if (why) return { why, items: [] };

  /** { tree, branch } for work of this repository, null for somebody else's, undefined when nothing says whose. */
  const placeOf = (labels) => {
    const written = labels[WORKTREE] || labels[FOLDER];
    if (!written) return undefined;
    const at = localPath(written);
    if (isInside(at, repo.managed) && !samePath(at, repo.managed)) {
      const name = path.relative(path.resolve(repo.managed), path.resolve(at)).split(path.sep)[0];
      const tree = path.join(repo.managed, name);
      const registered = repo.trees.find((t) => samePath(t.path, tree));
      return { tree, name, branch: labels[BRANCH] || (registered && registered.branch) || undefined, registered };
    }
    // The containers a compose file started in the main checkout are the everyday ones.
    if (labels[WORKTREE] && samePath(at, repo.main)) return { tree: repo.main, name: null, branch: labels[BRANCH] };
    return null;
  };
  const sameTree = (a, b) => Boolean(a && b && samePath(a.tree, b.tree));
  const time = (...stamps) => Math.max(0, ...stamps.map((s) => Date.parse(s)).filter(Number.isFinite));

  const containers = inspectAll(docker, 'container', ['ps', '-aq', '--no-trunc']).map((c) => {
    const labels = (c.Config && c.Config.Labels) || {};
    return {
      id: c.Id, name: c.Name.replace(/^\//, ''), labels, project: labels[PROJECT], place: placeOf(labels), image: c.Image,
      running: Boolean(c.State.Running || c.State.Restarting || c.State.Paused), moved: time(c.Created, c.State.StartedAt, c.State.FinishedAt),
      binds: (c.Mounts || []).filter((m) => m.Type === 'bind').map((m) => localPath(m.Source)),
      volumes: (c.Mounts || []).filter((m) => m.Type === 'volume').map((m) => m.Name),
      networks: Object.entries((c.NetworkSettings && c.NetworkSettings.Networks) || {}).flatMap(([name, n]) => [name, n.NetworkID]),
    };
  });
  const ofProject = (project) => containers.filter((c) => c.project === project);
  /** The place of a whole project: that of its containers when they agree, null when they do not, undefined without any. */
  const placeOfProject = (project) => {
    const all = ofProject(project);
    if (!all.length) return undefined;
    return all[0].place && all.every((c) => sameTree(c.place, all[0].place)) ? all[0].place : null;
  };

  const items = [];
  const add = (kind, name, ref, place, facts, extra = {}) => {
    const branch = place && place.branch;
    const merged = branch ? work.mergedWork(branch) : { merged: 'unknown' };
    items.push({
      kind, name, ref, branch, pr: merged.pr, tree: place && place.tree, ...extra,
      facts: {
        kind: kind === 'image' ? 'network' : kind, owner: place ? 'ours' : place === null ? 'other' : 'unknown',
        where: place && samePath(place.tree, repo.main) ? 'main' : 'managed', merged: merged.merged, use: 'no',
        named: Boolean(named && place && (branch === named || (!branch && place.name === named.replace(/\//g, '-')))),
        get tree() { return workState(place.tree, merged.merged); },
        ...facts,
      },
    });
  };

  for (const c of containers) {
    add('container', c.name, c.id, c.place, { use: c.running ? 'yes' : 'no', recent: now - c.moved < day }, {
      binds: c.running ? c.binds : [],
      stop: c.running ? (c.project ? `docker compose -p ${c.project} stop` : `docker stop ${c.name}`) : undefined,
    });
  }
  const placeFor = (labels) => {
    const own = placeOf(labels);
    if (own !== undefined || !labels[PROJECT]) return own;
    return placeOfProject(labels[PROJECT]);
  };
  // Used by a container of other work: neither unused nor only this work's.
  const usedElsewhere = (place, uses) => containers.some((c) => uses(c) && !sameTree(c.place, place));

  for (const n of inspectAll(docker, 'network', ['network', 'ls', '-q', '--no-trunc'])) {
    if (['bridge', 'host', 'none'].includes(n.Name) || n.Ingress) continue;
    const place = placeFor(n.Labels || {});
    add('network', n.Name, n.Id, place, { use: usedElsewhere(place, (c) => c.networks.includes(n.Id)) ? 'yes' : 'no', recent: now - time(n.Created) < day });
  }
  for (const v of inspectAll(docker, 'volume', ['volume', 'ls', '-q'])) {
    const labels = v.Labels || {};
    const place = placeFor(labels);
    const project = labels[PROJECT];
    const uses = (c) => c.volumes.includes(v.Name);
    const elsewhere = usedElsewhere(place, uses);
    const created = time(v.CreatedAt);
    add('volume', v.Name, v.Name, place, {
      use: elsewhere ? 'yes' : 'no',
      recent: now - Math.max(created, ...containers.filter(uses).map((c) => c.moved)) < day,
      disposable: labels[DISPOSABLE] === 'true',
      dedicated: Boolean(place && project && !elsewhere && sameTree(placeOfProject(project), place) && v.Name.startsWith(`${project}_`) && created >= madeAt(place)),
    });
  }
  for (const i of inspectAll(docker, 'image', ['images', '-q', '--no-trunc', '--filter', `label=${WORKTREE}`])
    .concat(inspectAll(docker, 'image', ['images', '-q', '--no-trunc', '--filter', `label=${PROJECT}`]))) {
    if (items.some((item) => item.kind === 'image' && item.id === i.Id)) continue;
    const tags = i.RepoTags || [];
    const place = placeFor((i.Config && i.Config.Labels) || {});
    add('image', tags[0] || i.Id.slice(0, 19), tags[0] || i.Id, place, {
      ...(tags.length > 1 ? { owner: place === null ? 'other' : 'unknown' } : {}),
      use: usedElsewhere(place, (c) => c.image === i.Id) ? 'yes' : 'no', recent: now - time(i.Created, i.Metadata && i.Metadata.LastTagTime) < day,
    }, { id: i.Id, note: tags.length > 1 ? '名前が 2 つ以上付いたイメージ' : undefined });
  }
  return { why: null, items };

  /** When the worktree was made (ms, to the second as volumes are): git writes this file once. */
  function madeAt(place) {
    if (!place.registered || !place.registered.exists) return Infinity;
    try {
      const pointer = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(path.join(place.tree, '.git'), 'utf8'));
      return Math.floor(fs.statSync(path.join(path.resolve(place.tree, pointer[1]), 'commondir')).mtimeMs / 1000) * 1000;
    } catch { return Infinity; }
  }
}

const REMOVE = {
  container: (ref) => ['rm', '-v', ref], network: (ref) => ['network', 'rm', ref], volume: (ref) => ['volume', 'rm', ref], image: (ref) => ['image', 'rm', ref],
};
/** Never forced: Docker itself refuses a running container and whatever is still used. */
function removeDocker(item, docker = runDocker) {
  const run = docker(REMOVE[item.kind](item.ref));
  if (run.status !== 0) throw new Error(run.stderr || `docker が終了コード ${run.status} を返した`);
}

module.exports = { collectDocker, removeDocker, LABEL };
