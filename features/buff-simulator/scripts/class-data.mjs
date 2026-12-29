import { classCodeIssue } from '../../../frontend/class-code.ts';

// Preserve the published IDs and the simulator's independently cached runtime files.
export function buildBuffClassData(roster, reference) {
  if (!Array.isArray(roster) || !roster.length) throw new Error('classes.json 必須是非空的職業陣列。');
  const classes = [];
  const profiles = [];
  const ids = new Set();
  const fields = new Set(['code', 'enabled', 'uniquenessGroup', 'effects', 'challengeEffects', 'skillVersions']);
  for (const [index, row] of roster.entries()) {
    const code = row?.code;
    const issue = classCodeIssue(code);
    if (issue) throw new Error('classes.json 第 ' + (index + 1) + ' 筆 code ' + (JSON.stringify(code) ?? '未填') + '。' + issue);
    const id = code.toLowerCase();
    if (ids.has(id)) throw new Error('classes.json 重複的職業代碼 ' + code);
    ids.add(id);
    const unknown = Object.keys(row).find(key => !fields.has(key));
    if (unknown) throw new Error('classes.json ' + code + ' 未知欄位 ' + unknown);
    const { enabled, uniquenessGroup, ...profile } = row;
    if (typeof enabled !== 'boolean') throw new Error('classes.json ' + code + '.enabled 必須為 true 或 false。');
    if (uniquenessGroup !== undefined && (typeof uniquenessGroup !== 'string' || !uniquenessGroup.trim())) {
      throw new Error('classes.json ' + code + '.uniquenessGroup 必須為非空字串。');
    }
    classes.push({ id, code, name: code, enabled, ...(uniquenessGroup ? { uniquenessGroup } : {}) });
    profiles.push({ classId: id, ...profile });
  }

  // Keep supplied entries intact so the catalog parser still rejects duplicates and unknown codes.
  if (!Array.isArray(reference?.roles)) throw new Error('skill-reference.json 缺少 roles 陣列。');
  const described = new Set(reference.roles.map(role => role.code));
  const missing = classes.filter(row => !described.has(row.code)).map(({ code }) => ({ code, skills: [] }));
  return {
    classes,
    classEffects: { schemaVersion: 2, classes: profiles },
    skillReference: { ...reference, roles: [...reference.roles, ...missing] },
  };
}
