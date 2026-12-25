const logistics = {
  id: 'demo-logistics', name: '上海沪供供应链', fullName: '上海沪供供应链有限公司',
  initials: '沪供', color: 'logistics', pinned: true, recentlyActive: true, industry: '物流', specialty: '进出口', district: '浦东',
  tagline: '跨境物流一站式履约，服务 200+ 外贸企业', jobCount: 3, viewCount: '2.4k', contactCount: 86,
  foundedYear: 2016, size: '50–100 人', verified: true,
  description: '专注中日韩跨境物流与进出口履约，提供订舱、报关、拖车、仓储一体化服务，年操作量 1.2 万标箱。',
  businessTags: ['跨境物流', '报关代理', '仓储配送', '日韩线'],
  offers: [{ id: 'shipping', title: '华东区船务代理合作', description: '需求 · 长期 · 日韩线为主', postId: 'demo-shipping' }],
  needs: [{ id: 'sales', title: '跨境物流销售经理', description: '招聘 · 15–25K · 上海', postId: 'demo-sales', hiring: true }],
  update: '新增日韩线包舱资源，10 月起每周三班直航…',
};

export const companyExamples = [
  logistics,
  { id: 'demo-medical', name: '瑞泰医疗器械', initials: '瑞泰', color: 'medical', industry: '医疗', specialty: '器械',
    district: '徐汇', tagline: '二类医疗器械代理，覆盖长三角 60 家医院', homeTagline: '二类医疗器械代理与医院渠道对接', verified: true, recentlyActive: true, jobCount: 1, viewCount: '1.1k' },
  { id: 'demo-technology', name: '云图数据科技', initials: '云图', color: 'technology', industry: '科技', district: '杨浦',
    tagline: '企业数据中台与 BI 可视化，服务制造业客户', verified: true, recentlyActive: true, jobCount: 5, viewCount: '3.7k' },
  { id: 'demo-manufacturing', name: '海川精密制造', initials: '海川', color: 'manufacturing', industry: '制造', district: '嘉定',
    tagline: '精密结构件加工，寻找汽车零部件长期订单', verified: false, jobCount: 0, viewCount: 680 },
];

export const examplePosts = [
  { id: 'demo-shipping', authorType: 'company', companyId: logistics.id, kind: 'request', category: '创业合作',
    label: '企业业务', title: '寻求华东区船务代理长期合作', summary: '现有日韩线稳定货量，寻找具备报关与拖车能力的合作伙伴…',
    validity: '30 天有效', industry: '物流', district: '浦东', author: { name: logistics.name, initial: '沪' }, authorVerified: true },
  { id: 'demo-internship', kind: 'opportunity', category: '求职招聘', label: '求职内推',
    title: '浦东 React 前端实习内推（可转正）', summary: '团队在做企业协作产品，希望熟悉 React 与 TypeScript…',
    validity: '30 天有效', industry: '互联网', district: '浦东', author: { name: '校友资源', initial: '校' } },
  { id: 'demo-help', kind: 'request', category: '生活互助', label: '生活求助',
    title: '求推荐虹口附近靠谱的儿科医生', summary: '', validity: '7 天有效', industry: '生活', district: '虹口',
    author: { name: '校友求助', initial: '校' } },
];

export const exampleCompanyProfile = { ...logistics, status: 'approved', preview: true };
export const exampleCompanyDashboard = { views: 426, contacts: 18, favorites: 7 };
export const exampleCompanyPosts = [
  { ...examplePosts[0], title: '寻求华东区船务代理合作', pinned: true },
  { id: 'demo-sales', authorType: 'company', companyId: logistics.id, kind: 'opportunity', label: '招聘',
    title: '跨境物流销售经理（在招）', summary: '招聘 · 15–25K · 上海', validity: '30 天有效', industry: '物流', author: { name: logistics.name, initial: '沪' } },
];

export function exampleCompanies({ query = '', industry = '', district = '', hiring = false, activeOnly = false } = {}, companies = companyExamples) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return companies.filter((company) => (!industry || company.industry === industry ||
      (industry === '物流贸易' && ['物流', '贸易'].includes(company.industry))) &&
    (!district || district === '上海' || company.district === district) && (!hiring || company.jobCount > 0) && (!activeOnly || company.recentlyActive) &&
    terms.every((term) => [company.name, company.tagline, company.industry, company.district]
      .some((field) => field.toLowerCase().includes(term))));
}

export function examplePost(id, posts = examplePosts, companyPosts = exampleCompanyPosts) {
  const post = [...posts, ...companyPosts].find((item) => item.id === id);
  return post ? { ...post, description: post.summary || post.title, preview: true } : null;
}
