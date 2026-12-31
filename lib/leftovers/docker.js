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

/**
 * A folder as another system wrote it: WSL and Windows share one Docker, Docker Desktop has its own names for the disks,
 * and Git Bash hands on `/c/...`. Null when it is no full path here: read from wherever this runs, a relative one would
 * point into the wrong repository.
 */
function localPath(written, platform = process.platform) {
  if (platform === 'win32') {
    const at = written.replace(/^(?:\/run\/desktop\/mnt\/host|\/mnt|\/host_mnt)?\/([a-zA-Z])(?=\/)/, '$1:');
    return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(at) ? at : null;
  }
  const disk = /^(?:([a-zA-Z]):|\/run\/desktop\/mnt\/host\/([a-zA-Z]))[\\/](.*)$/.exec(written);
  if (disk) return `/mnt/${(disk[1] || disk[2]).toLowerCase()}/${disk[3].replace(/\\/g, '/')}`;
  if (!written.startsWith('/')) return null;
  return platform === 'darwin' ? written.replace(/^\/host_mnt(?=\/)/, '') : written;
}

class NoAnswer extends Error {}

/** Throws NoAnswer: a list that could not be read is not an empty one. */
function inspectAll(docker, type, list) {
  const refuse = (run) => { throw new NoAnswer(`Docker の一覧を読めなかった: ${run.stderr || `終了コード ${run.status}`}`); };
  const listed = docker(list);
  if (listed.status !== 0) refuse(listed);
  const ids = [...new Set(listed.stdout.split(/\s+/).filter(Boolean))];
  const found = [];
  for (let i = 0; i < ids.length; i += 100) {
    const run = docker([type, 'inspect', ...ids.slice(i, i + 100)]);
    // One that has gone in between makes the command fail and is missing from the output. So is one Docker cannot tell of.
    if (run.status !== 0 && (!run.stderr || run.stderr.split('\n').some((line) => line.trim() && !/no such|: network \S+ not found$/i.test(line.trim())))) refuse(run);
    try { found.push(...JSON.parse(run.stdout)); } catch { refuse(run); }
  }
  return found;
}

// The project's name is worth something only when it has the whole name of the worktree in it.
const plain = (name) => name.toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/_/g, '-');
const names = (text, tree) => Boolean(plain(tree)) && `-${plain(text)}-`.includes(`-${plain(tree)}-`);
const TOGETHER = 5 * 60 * 1000;
const UNNAMED = /^[0-9a-f]{64}$/;

/**
 * @param {object} context from collect.js: repo, work, named, now, day, workState
 * @returns {{ why: string|null, items: object[] }}
 */
function collectDocker({ docker = runDocker, ...context }) {
  const why = whyNot(docker);
  if (why) return { why, items: [] };
  try {
    return { why: null, items: look({ docker, ...context }) };
  } catch (error) {
    if (error instanceof NoAnswer) return { why: error.message, items: [] };
    throw error;
  }
}

function look({ repo, work, named, now, day, workState, docker }) {
  // The trunk and its like are never finished work.
  const finishes = (branch) => (branch && !repo.keeps(branch) ? branch : undefined);
  /** { tree, branch } for work of this repository, null for somebody else's, undefined when nothing says whose. */
  const placeOf = (labels) => {
    const written = labels[WORKTREE] || labels[FOLDER];
    if (!written) return undefined;
    const at = localPath(written);
    if (!at) return undefined;
    if (isInside(at, repo.managed) && !samePath(at, repo.managed)) {
      const name = path.relative(path.resolve(repo.managed), path.resolve(at)).split(path.sep)[0];
      const tree = path.join(repo.managed, name);
      const registered = repo.trees.find((t) => samePath(t.path, tree));
      // Marked for another branch than the worktree has now: which of the two it is of is not known.
      const open = registered && registered.branch;
      const other = Boolean(labels[BRANCH] && open && labels[BRANCH] !== open);
      return { tree, name, branch: finishes(other ? undefined : labels[BRANCH] || open), registered, other: other ? labels[BRANCH] : undefined };
    }
    // The containers a compose file started in the main checkout are the everyday ones.
    if (labels[WORKTREE] && samePath(at, repo.main)) return { tree: repo.main, name: null, branch: finishes(labels[BRANCH]) };
    return null;
  };
  // In the main checkout, one branch after the other.
  const sameWork = (a, b) => Boolean(a && b && samePath(a.tree, b.tree) && (a.name !== null || a.branch === b.branch));
  const time = (...stamps) => Math.max(0, ...stamps.map((s) => Date.parse(s)).filter(Number.isFinite));

  const containers = inspectAll(docker, 'container', ['ps', '-aq', '--no-trunc']).map((c) => {
    const labels = (c.Config && c.Config.Labels) || {};
    return {
      id: c.Id, name: c.Name.replace(/^\//, ''), labels, project: labels[PROJECT], place: placeOf(labels), image: c.Image, created: time(c.Created),
      running: Boolean(c.State.Running || c.State.Restarting || c.State.Paused), moved: time(c.Created, c.State.StartedAt, c.State.FinishedAt),
      binds: (c.Mounts || []).filter((m) => m.Type === 'bind').map((m) => localPath(m.Source)).filter(Boolean),
      volumes: (c.Mounts || []).filter((m) => m.Type === 'volume').map((m) => m.Name),
      networks: Object.entries((c.NetworkSettings && c.NetworkSettings.Networks) || {}).flatMap(([name, n]) => [name, n.NetworkID]),
    };
  });
  const ofProject = (project) => containers.filter((c) => c.project === project);
  /** The place of a whole project: that of its containers when they agree, null when they do not, undefined without any. */
  const placeOfProject = (project) => {
    const all = ofProject(project);
    if (!all.length) return undefined;
    return all[0].place && all.every((c) => sameWork(c.place, all[0].place)) ? all[0].place : null;
  };

  const items = [];
  const volumes = inspectAll(docker, 'volume', ['volume', 'ls', '-q']);
  /**
   * Was a volume made for this work, and used by nobody else? Compose hands it on to the containers of whoever starts
   * the project next, so it must be younger than the worktree and in a project of this worktree alone - and, unless the
   * name of the project says which product it is of too, made together with every container that uses it.
   */
  const madeFor = (place, project, name) => {
    const made = volumes.filter((v) => v.Name === name).map((v) => time(v.CreatedAt))[0];
    const users = containers.filter((c) => c.volumes.includes(name));
    const together = users.length > 0 && users.every((c) => Math.abs(c.created - made) <= TOGETHER);
    if (!place || !made) return false;
    return project ? made >= madeAt(place) && ownProject(project, place) && (saysBoth(project, place) || together) : together;
  };

  const add = (kind, name, ref, place, facts, extra = {}) => {
    const branch = place && place.branch;
    const merged = branch ? work.mergedWork(branch) : { merged: 'unknown' };
    items.push({
      kind, name, ref, branch, pr: merged.pr, tree: place ? place.tree : undefined, treeName: place ? place.name : undefined,
      note: place && place.other ? `印の枝 ${place.other} が、作業ツリーの今の枝と違う。どちらの作業のものか確かめ、要らなければ手で消す` : undefined, ...extra,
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
      keepVolumes: !c.volumes.filter((name) => UNNAMED.test(name)).every((name) => madeFor(c.place, c.project, name)),
      stop: c.running ? (c.project && sameWork(placeOfProject(c.project), c.place) ? `docker compose -p ${c.project} stop` : `docker stop ${c.name}`) : undefined,
    });
  }
  const placeFor = (labels) => {
    const own = placeOf(labels);
    if (own !== undefined || !labels[PROJECT]) return own;
    return placeOfProject(labels[PROJECT]);
  };
  // Used by a container of other work: neither unused nor only this work's.
  const usedElsewhere = (place, uses) => containers.some((c) => uses(c) && !sameWork(c.place, place));
  // Without its containers nothing would tell whose it is.
  const led = (labels) => ({ ledByContainers: !(labels || {})[WORKTREE] });
  const lastMove = (made, uses) => Math.max(made, ...containers.filter(uses).map((c) => c.moved));

  for (const n of inspectAll(docker, 'network', ['network', 'ls', '-q', '--no-trunc'])) {
    if (['bridge', 'host', 'none'].includes(n.Name) || n.Ingress) continue;
    const place = placeFor(n.Labels || {});
    const uses = (c) => c.networks.includes(n.Id);
    add('network', n.Name, n.Id, place, { use: usedElsewhere(place, uses) ? 'yes' : 'no', recent: now - lastMove(time(n.Created), uses) < day }, led(n.Labels));
  }
  for (const v of volumes) {
    const labels = v.Labels || {};
    const place = placeFor(labels);
    const project = labels[PROJECT];
    const uses = (c) => c.volumes.includes(v.Name);
    const elsewhere = usedElsewhere(place, uses);
    const created = time(v.CreatedAt);
    add('volume', v.Name, v.Name, place, {
      use: elsewhere ? 'yes' : 'no',
      recent: now - lastMove(created, uses) < day,
      disposable: labels[DISPOSABLE] === 'true',
      dedicated: Boolean(project && !elsewhere && v.Name.startsWith(`${project}_`) && madeFor(place, project, v.Name)),
    }, { ...led(labels), project });
  }
  for (const i of inspectAll(docker, 'image', ['images', '-q', '--no-trunc', '--filter', `label=${WORKTREE}`])
    .concat(inspectAll(docker, 'image', ['images', '-q', '--no-trunc', '--filter', `label=${PROJECT}`]))) {
    if (items.some((item) => item.kind === 'image' && item.id === i.Id)) continue;
    const tags = i.RepoTags || [];
    const place = placeFor((i.Config && i.Config.Labels) || {});
    const uses = (c) => c.image === i.Id;
    add('image', tags[0] || i.Id.slice(0, 19), tags[0] || i.Id, place, {
      ...(tags.length > 1 ? { owner: place === null ? 'other' : 'unknown' } : {}),
      use: usedElsewhere(place, uses) ? 'yes' : 'no', recent: now - lastMove(time(i.Created, i.Metadata && i.Metadata.LastTagTime), uses) < day,
    }, { ...led(i.Config && i.Config.Labels), id: i.Id, note: tags.length > 1 ? '名前が 2 つ以上付いたイメージ' : undefined });
  }
  return items;

  /**
   * Is the project of this worktree alone? Compose names one after the folder it is started in, so every checkout with an
   * `infra/` shares the project "infra", volumes and all, and the containers only tell who started it last. So the name
   * must have that of the worktree in it, and not by chance.
   */
  function ownProject(project, place) {
    if (!place.name || !names(project, place.name) || names(path.basename(repo.main), place.name)) return false;
    return ofProject(project).length > 0 && ofProject(project).every((c) => {
      const folder = localPath(c.labels[FOLDER] || '');
      return sameWork(c.place, place) && folder && (samePath(folder, place.tree) || !names(path.basename(folder), place.name));
    });
  }

  function saysBoth(project, place) {
    return names(`-${plain(project)}-`.replace(`-${plain(place.name)}-`, '-'), path.basename(repo.main));
  }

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
  container: (ref, keepVolumes) => ['rm', ...(keepVolumes ? [] : ['-v']), ref], network: (ref) => ['network', 'rm', ref], volume: (ref) => ['volume', 'rm', ref], image: (ref) => ['image', 'rm', ref],
};
/** Never forced: Docker itself refuses a running container and whatever is still used. */
function removeDocker(item, docker = runDocker) {
  const run = docker(REMOVE[item.kind](item.ref, item.keepVolumes));
  if (run.status !== 0) throw new Error(run.stderr || `docker が終了コード ${run.status} を返した`);
}

module.exports = { collectDocker, removeDocker, localPath, LABEL };
