'use strict';

// 3.12.0 (#286): the trunk of a product whose default branch is not main / master - the one rule behind the default
// base of `quality-context` and of the commit-message check. The gate (templates/hooks/quality-gate.cjs,
// `productTrunk`) and the nextjs-react mutation scope (changed-ranges.mjs) run without this package and hold the same
// rule in their own words; the documents define it in quality-policy.md §2.

/**
 * origin's default branch D, when it is not main / master, origin/D is there, and the manifest committed at HEAD
 * declares it in `workflow.protectedBranches`. Otherwise null: everything stays on origin/main.
 * @param {(args: string[]) => string|null} git  runs git; its output, or null on failure
 */
function productTrunk(git) {
  const named = /^refs\/remotes\/origin\/(.+)$/.exec((git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']) || '').trim());
  const branch = named && named[1];
  if (!branch || /^(?:main|master)$/i.test(branch)) return null;
  if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]) === null) return null;
  try {
    const { workflow } = JSON.parse((git(['cat-file', '-p', 'HEAD:.ai-dev-helm.json']) || '').replace(/^\uFEFF/, ''));
    return workflow.protectedBranches.some((b) => String(b).toLowerCase() === branch.toLowerCase()) ? branch : null;
  } catch {
    return null; // no manifest, no declaration, or one that cannot be read
  }
}

/**
 * `{ first, last }`: origin/D as the base to try first, or - on D itself, where the next step is main and a diff
 * against origin/D would be empty - only when no main / master is there. Both null without such a trunk.
 */
function trunkBase(git) {
  const trunk = productTrunk(git);
  if (!trunk) return { first: null, last: null };
  const onIt = (git(['branch', '--show-current']) || '').trim() === trunk;
  return onIt ? { first: null, last: `origin/${trunk}` } : { first: `origin/${trunk}`, last: null };
}

module.exports = { productTrunk, trunkBase };
