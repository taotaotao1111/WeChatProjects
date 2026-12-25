// Only the allowlisted fields below may be copied to an approved company.
function profileFields(row) {
  const { shortName, foundedYear, description, businessTags, qualifications, relatedEntities,
    affiliations, needs, news, logoImage } = row;
  return { shortName, foundedYear, description, businessTags, qualifications, relatedEntities,
    affiliations, needs, news, ...(logoImage ? { logoImage } : {}) };
}

function normalize(input, { key, readAvatar, industries, districts, InputError }) {
  function check(ok, label) { if (!ok) throw new InputError(label + '格式不正确'); }
  function text(value, max, label, required = false) {
    const s = value == null ? '' : value;
    check(typeof s === 'string' && s.length <= max && (!required || s.trim()), label);
    return s.trim();
  }
  function list(values, max, read) {
    if (values == null) return [];
    check(Array.isArray(values) && values.length <= max, '资料列表');
    return values.map(v => { check(v != null, '列表项'); return read(v); });
  }
  const { company: c, contact = {}, logo } = input;
  check(c && contact, '企业资料');
  const name = text(c.full_name, 60, '企业全称', true);
  const licenseNumber = text(c.unified_social_credit_code, 18, '信用代码', true).toUpperCase();
  check(/^[A-Z0-9]{18}$/.test(licenseNumber), '信用代码');
  const district = text(c.district, 20, '地区', true).replace(/区$/, '');
  check(districts.includes(district), '上海行政区');
  const raw = text(c.primary_industry, 80, '行业', true);
  const industry = industries.slice(1).find(i => raw.startsWith(i)) || '其他';
  const relatedEntities = list(input.related_entities, 10, v => ({
    name: text(v.full_name, 60, '关联公司', true), relationship: text(v.relationship, 160, '关联关系'),
  }));
  const qualifications = list(input.qualifications, 30, v => {
    const holder = text(v.holder, 60, '持证单位', true);
    check(holder === name || relatedEntities.some(r => r.name === holder), '持证单位');
    const validUntil = text(v.valid_until, 10, '有效期');
    check(!validUntil || /^\d{4}-(0[1-9]|1[0-2])(-([012]\d|3[01]))?$/.test(validUntil), '有效期');
    return { holder, name: text(v.name, 100, '资质名称', true), number: text(v.certificate_no, 60, '证书编号'), validUntil };
  });
  const jobs = list(input.jobs, 10, j => {
    const lines = [j.summary, j.headcount, j.location, j.weekly_attendance, j.duration, j.reports_to]
      .map(v => text(v, 300, '岗位说明')).filter(Boolean);
    for (const [field, label] of [['responsibilities','岗位职责'], ['requirements','岗位要求'], ['benefits','实习福利']]) {
      if (j[field]?.length) lines.push(label, ...list(j[field], 30, v => text(v, 500, label)));
    }
    return { title: text(j.title, 30, '岗位名称', true), description: text(lines.join('\n'), 2000, '岗位正文', true),
      applicationEmail: text(j.apply?.email, 120, '投递邮箱'), subject: text(j.apply?.email_subject_template, 120, '邮件主题'),
      materials: list(j.apply?.materials, 12, v => text(v, 200, '材料')), note: text(j.apply?.note, 300, '投递说明') };
  });
  const phone = text(contact.phone, 20, '联系电话').replace(/\s/g, '');
  check(!phone || /^1\d{10}$/.test(phone), '联系电话');
  const email = text(contact.email, 120, '联系邮箱');
  check(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), '联系邮箱');
  return {
    _id: key('companyImport', licenseNumber), recordType: 'companyImport', status: 'unclaimed', createdAt: Date.now(),
    name, licenseNumber, district, industry, shortName: text(c.display_name, 30, '简称'),
    tagline: text(c.tagline, 80, '一句话业务', true), description: text(c.description || c.short_description, 1000, '企业简介'),
    foundedYear: text(c.established_date, 10, '成立时间').slice(0,4),
    businessTags: list(c.tags, 6, v => text(v, 20, '标签', true)), qualifications, relatedEntities,
    affiliations: list(input.affiliations, 20, v => text(v, 160, '行业参与')),
    needs: list(input.cooperation_needs, 20, v => ({ title: text(v.title, 60, '需求', true),
      description: [text(v.type, 30, '类型'), text(v.region, 40, '区域')].filter(Boolean).join(' · ') })),
    news: list(input.news, 30, v => ({ date: text(v.date, 10, '日期'), title: text(v.title, 120, '动态', true) })),
    ...(logo ? { logoImage: readAvatar(logo, '企业标识') } : {}),
    privateContact: { name: text(contact.name, 40, '联系人'), title: text(contact.title, 40, '职务'),
      phone, email, wechat: text(contact.wechat, 50, '微信'), address: text(contact.address, 120, '联系地址'),
      organization: text(contact.organization, 60, '名片单位') },
    registeredAddress: text(c.registered_address, 120, '注册地址'), jobDrafts: jobs,
  };
}
module.exports = { normalize, profileFields };
