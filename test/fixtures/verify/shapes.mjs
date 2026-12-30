// データのつながり方をすべて作って調べる: フォルダの親子と持ち主の会社から、資料が見える範囲を決める設計
const FOLDERS = 3;
const COMPANIES = [0, 1];
const pick = (n, xs) => (n === 0 ? [[]] : pick(n - 1, xs).flatMap((r) => xs.map((x) => [...r, x])));

// フォルダから上へたどる。輪になっていれば null
const upward = (parent, folder) => {
  const path = [folder];
  for (let p = parent[folder]; p !== -1; p = parent[p]) {
    if (path.includes(p)) return null;
    path.push(p);
  }
  return path;
};

function* shapes({ sameOwner }) {
  for (const owner of pick(FOLDERS, COMPANIES)) {
    for (const parent of pick(FOLDERS, [-1, ...owner.keys()])) {
      const paths = owner.map((_, folder) => upward(parent, folder));
      if (paths.includes(null)) continue;
      if (sameOwner && parent.some((p, folder) => p !== -1 && owner[p] !== owner[folder])) continue;
      // 上のどれかのフォルダを自分の会社が持っていれば、資料が見える
      const visible = COMPANIES.map((user) => paths.flatMap((path, folder) => (path.some((x) => owner[x] === user) ? [folder] : [])));
      yield { owner, parent, visible };
    }
  }
}

export default ({ enumerate }) => [
  enumerate({
    name: '資料が見える範囲',
    scope: `会社 ${COMPANIES.length}・フォルダ ${FOLDERS} まで`,
    notCovered: '個人への共有、削除したフォルダ',
    cases: () => shapes({ sameOwner: true }),
    rules: { 'よその会社の資料は見えない': (s) => s.visible.every((folders, user) => folders.every((folder) => s.owner[folder] === user)) },
    reach: { '3 段のフォルダ': (s) => s.parent.some((p) => p !== -1 && s.parent[p] !== -1) },
    broken: [{ name: '親と子の会社をそろえない', breaks: ['よその会社の資料は見えない'], cases: () => shapes({ sameOwner: false }) }],
  }),
];
