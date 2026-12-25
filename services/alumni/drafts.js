const prefix = 'wulihulian:draft:v1:';

export function readDraft(key) {
  try {
    const value = wx.getStorageSync(prefix + key);
    if (!value || value.version !== 1 || !Number.isFinite(value.savedAt)) return null;
    if (!key.startsWith('form:') && !['title', 'description', 'submissionId'].every(field => typeof value[field] === 'string')) return null;
    if (Date.now() - value.savedAt > 30 * 86400000) { removeDraft(key); return null; }
    return value;
  } catch { return null; }
}

export function writeDraft(key, value) {
  wx.setStorageSync(prefix + key, { ...value, version: 1, savedAt: Date.now() });
}

export function removeDraft(key) { wx.removeStorageSync(prefix + key); }

// WeChat isolates storage by user and app. Scope within that storage by form and target.
export function initFormDraft(page, key, fields) {
  page.draftKey = key;
  page.draftFields = fields;
  const draft = readDraft(key);
  if (!draft) return null;
  page.setData({ draftStatus: '已恢复上次草稿' });
  return pickFields(draft, fields);
}

function pickFields(source, fields) {
  const result = {};
  for (const key of fields) {
    const value = source[key];
    if (typeof value === 'string' || Number.isInteger(value) ||
        (Array.isArray(value) && value.every(item => typeof item === 'string'))) result[key] = value;
  }
  return result;
}

export function clearFormDraft(page) {
  clearTimeout(page.draftTimer);
  page.draftDirty = false;
  try {
    removeDraft(page.draftKey);
    page.setData({ draftStatus: '' });
    return true;
  } catch {
    page.setData({ draftStatus: '本机草稿清除失败' });
    return false;
  }
}

export async function confirmDiscard() {
  const result = await wx.showModal({ title: '清空本机草稿？', content: '将撤销本次未提交的修改，已提交的资料不会受到影响。', confirmText: '清空', confirmColor: '#ae3434' });
  return result.confirm;
}

export const formDraftMethods = {
  draftInput(event) {
    const field = event.currentTarget.dataset.field;
    if (!this.draftFields?.includes(field)) return;
    this.setData({ ['fields.' + field]: event.detail.value });
    this.queueDraft();
  },
  queueDraft() {
    if (!this.draftKey) return;
    this.draftDirty = true;
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.persistDraft(), 350);
  },
  persistDraft(formValues) {
    clearTimeout(this.draftTimer);
    if (!this.draftKey || (!this.draftDirty && !formValues)) return;
    try {
      const values = pickFields({ ...this.draftValues(), ...formValues }, this.draftFields);
      writeDraft(this.draftKey, values);
      this.draftDirty = false;
      this.setData({ draftStatus: '草稿已保存到本机' });
    } catch {
      this.draftDirty = true;
      this.setData({ draftStatus: '草稿保存失败，请暂勿退出' });
    }
  },
  onHide() { this.persistDraft(); },
  onUnload() { this.persistDraft(); },
  async discardDraft() {
    if (this.data.busy || this.data.submitting || !await confirmDiscard()) return;
    if (clearFormDraft(this)) this.resetForm();
  },
};
