import { usingCloud } from '../services/alumni/data';

export function openDirectMessage(targetType, targetId, activityId = '') {
  if (!usingCloud || typeof targetId !== 'string' || !/^[a-f0-9]{32}$/.test(targetId)) {
    wx.showToast({ title: '请从云端真实内容发起私信', icon: 'none' });
    return;
  }
  const args = 'targetType=' + encodeURIComponent(targetType) + '&targetId=' + encodeURIComponent(targetId);
  wx.navigateTo({ url: '/pages/direct-thread/index?' + args + (activityId ? '&activityId=' + encodeURIComponent(activityId) : '') });
}
