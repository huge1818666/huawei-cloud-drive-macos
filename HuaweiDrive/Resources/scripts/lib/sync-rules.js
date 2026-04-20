import { normalizeMtimeMs } from './runtime.js';

export async function decideFileAction({ stat, dbRecord, existing, remoteFiles = [], getHash }) {
  if (stat.size === 0) {
    return { type: 'skip', reason: 'empty', detail: '空文件，跳过', updateDb: false };
  }

  if (!existing) {
    const hash = await getHash();
    const duplicate = remoteFiles.find(file => file.sha256 === hash && file.size === stat.size);
    if (duplicate) {
      return {
        type: 'skip',
        reason: 'sha256_match',
        detail: '云端已有相同内容',
        updateDb: true,
        hash,
        remoteId: duplicate.id,
      };
    }
    return { type: 'upload', reason: 'new' };
  }

  const normalizedStatMtime = normalizeMtimeMs(stat.mtimeMs);
  const normalizedDbMtime = normalizeMtimeMs(dbRecord?.mtime_ms);

  if (dbRecord && (stat.size !== dbRecord.size || normalizedStatMtime > normalizedDbMtime + 1000)) {
    const hash = await getHash();
    if (hash !== dbRecord.sha256) {
      if (existing.sha256 === hash) {
        return {
          type: 'skip',
          reason: 'cloud_current',
          detail: '云端已是最新',
          updateDb: true,
          hash,
          remoteId: existing.id,
        };
      }
      return { type: 'upload', reason: 'modified' };
    }

    return {
      type: 'skip',
      reason: 'hash_match',
      detail: '内容未变化',
      updateDb: true,
      hash,
      remoteId: existing.id,
    };
  }

  if (!dbRecord) {
    const hash = await getHash();
    if (existing.sha256 && hash === existing.sha256) {
      return {
        type: 'skip',
        reason: 'already_synced',
        detail: '云端已有相同文件',
        updateDb: true,
        hash,
        remoteId: existing.id,
      };
    }
    if (existing.sha256 && hash !== existing.sha256) {
      return { type: 'upload', reason: 'diff' };
    }
    if (!existing.sha256 && stat.size !== existing.size) {
      return { type: 'upload', reason: 'size_diff' };
    }
    return {
      type: 'skip',
      reason: 'already_synced',
      detail: '云端已有相同文件',
      updateDb: true,
      hash,
      remoteId: existing.id,
    };
  }

  return { type: 'skip', reason: 'unchanged', detail: '未修改', updateDb: false };
}
