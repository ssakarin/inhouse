(function() {
  'use strict';
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function renderDailyDetailGroup(title, items, valueOf) {
    return `<div class="daily-detail-group">
      <div class="daily-detail-group-title">${escapeHtml(title)} (${items.length}명)</div>
      <button class="export-btn" type="button" onclick="copyDailyDetailGroup(this)" ${items.length ? '' : 'disabled'}>환자 목록 복사</button>
      <span class="daily-detail-copy-status" role="status"></span>
      ${items.length ? items.map(item => `<div class="daily-detail-row">
        <span>${escapeHtml(item.name || '환자')}</span>
        <span>${escapeHtml(item.chartNo || '-')}</span>
        <span>${escapeHtml(valueOf(item) || '-')}</span>
      </div>`).join('') : '<div class="daily-detail-empty">해당 환자가 없습니다.</div>'}
    </div>`;
  }

  async function copyDailyDetailGroup(button) {
    const group = button.closest('.daily-detail-group');
    const status = group.querySelector('.daily-detail-copy-status');
    const rows = [...group.querySelectorAll('.daily-detail-row')].map(row =>
      [...row.querySelectorAll('span')].map(cell => cell.textContent.replace(/\s+/g, ' ').trim()).join('\t')
    );
    const text = [
      document.getElementById('dailyDetailTitle').textContent,
      group.querySelector('.daily-detail-group-title').textContent,
      '환자명\t차트번호\t상세 정보',
      ...rows
    ].join('\n');
    button.disabled = true;
    try {
      let copied = false;
      if (navigator.clipboard && window.isSecureContext) {
        try { await navigator.clipboard.writeText(text); copied = true; } catch {}
      }
      if (!copied) {
        const textarea = document.createElement('textarea');
        textarea.name = 'daily-detail-clipboard';
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.focus();
          textarea.select();
          if (!document.execCommand('copy')) throw new Error('클립보드 복사에 실패했습니다.');
        } finally {
          textarea.remove();
          button.focus();
        }
      }
      status.textContent = '복사되었습니다.';
    } catch (error) {
      status.textContent = error?.message || '복사에 실패했습니다.';
    } finally {
      button.disabled = false;
    }
  }
  window.copyDailyDetailGroup = copyDailyDetailGroup;

  function showDailyDetailGroup(key) {
    const result = document.getElementById('dailyDetailResult');
    if (!result) return;
    result.querySelectorAll('.daily-detail-count').forEach(card => {
      card.classList.toggle('active', card.dataset.group === key);
    });
    result.querySelectorAll('.daily-detail-panel').forEach(panel => {
      panel.classList.toggle('active', panel.dataset.group === key);
    });
    const guide = result.querySelector('.daily-detail-list-guide');
    if (guide) guide.style.display = 'none';
  }

  function closeDailyPatientDetails() {
    document.getElementById('dailyDetailOverlay')?.classList.remove('show');
  }

  function renderDailyDetailFinance(details) {
    const money = value => Number(value || 0).toLocaleString('ko-KR');
    const totals = [0, 0, 0];
    const rows = details.map((item, index) => {
      const amounts = [Number(item.insuredCopay || 0), Number(item.claimAmount || 0), Number(item.amount || 0)];
      amounts.forEach((value, column) => { totals[column] += value; });
      return `<tr><td>${index + 1}</td><td>${escapeHtml(item.name)}${item.chartNo ? ` (${escapeHtml(item.chartNo)})` : ''}</td>${amounts.map(value => `<td>${money(value)}</td>`).join('')}<td>${money(amounts.reduce((sum, value) => sum + value, 0))}</td></tr>`;
    }).join('');
    return `<div class="daily-detail-finance"><table aria-label="환자별 진료 금액 (원)"><thead><tr><th scope="col">순서</th><th scope="col">환자</th><th scope="col">자부담</th><th scope="col">공단부담</th><th scope="col">비급여</th><th scope="col">합계</th></tr></thead><tbody>${rows || '<tr><td colspan="6">해당 날짜의 환자가 없습니다.</td></tr>'}</tbody><tfoot><tr><td colspan="2">합계 (원)</td>${totals.map(value => `<td>${money(value)}</td>`).join('')}<td>${money(totals.reduce((sum, value) => sum + value, 0))}</td></tr></tfoot></table></div>`;
  }

  async function loadDailyPatientDetails() {
    const dateInput = document.getElementById('dailyDetailDate');
    const button = document.getElementById('dailyDetailBtn');
    const status = document.getElementById('dailyDetailStatus');
    const result = document.getElementById('dailyDetailResult');
    const overlay = document.getElementById('dailyDetailOverlay');
    const title = document.getElementById('dailyDetailTitle');
    const date = String(dateInput?.value || '').trim();
    overlay?.classList.add('show');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      status.textContent = '조회할 날짜를 선택해 주세요.';
      result.innerHTML = '';
      return;
    }
    title.textContent = `${date} 일간 진료 상세`;
    button.disabled = true;
    status.textContent = '진료 상세를 조회하는 중...';
    result.innerHTML = '';
    try {
      const response = await fetch(`/api/daily-patient-details?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `조회 실패 (${response.status})`);
      const details = Array.isArray(data.details) ? data.details : [];
      const groups = {
        noncovered: details.filter(item => Number(item.amount || 0) > 0),
        auto: details.filter(item => String(item.insuranceLabel || '').includes('자동차보험')),
        chuna: details.filter(item => Boolean(item.chunaLabel)),
        type1: details.filter(item => String(item.insuranceLabel || '').includes('1종')),
        type2: details.filter(item => String(item.insuranceLabel || '').includes('2종')),
        newPatient: details.filter(item => item.isNewPatient),
        reinitial: details.filter(item => item.isReinitialPatient),
        age65: details.filter(item => item.isAge65OrOlder),
        pharma: details.filter(item => item.hasPharmaTreatment),
        pharmaPackage: details.filter(item => item.hasPharmaPackageUsage)
      };
      result.innerHTML = `
        <div class="daily-detail-counts">
          <button class="daily-detail-count" type="button" data-group="newPatient" onclick="showDailyDetailGroup('newPatient')"><span>초진</span><strong>${groups.newPatient.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="reinitial" onclick="showDailyDetailGroup('reinitial')"><span>재초진</span><strong>${groups.reinitial.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="age65" onclick="showDailyDetailGroup('age65')"><span>65세 이상</span><strong>${groups.age65.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="pharma" onclick="showDailyDetailGroup('pharma')"><span>약침 시행</span><strong>${groups.pharma.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="pharmaPackage" onclick="showDailyDetailGroup('pharmaPackage')"><span>패키지 차감</span><strong>${groups.pharmaPackage.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="chuna" onclick="showDailyDetailGroup('chuna')"><span>추나 시행</span><strong>${groups.chuna.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="noncovered" onclick="showDailyDetailGroup('noncovered')"><span>비급여 금액</span><strong>${groups.noncovered.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="auto" onclick="showDailyDetailGroup('auto')"><span>자동차보험</span><strong>${groups.auto.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="type1" onclick="showDailyDetailGroup('type1')"><span>1종</span><strong>${groups.type1.length}명</strong></button>
          <button class="daily-detail-count" type="button" data-group="type2" onclick="showDailyDetailGroup('type2')"><span>2종</span><strong>${groups.type2.length}명</strong></button>
        </div>
        <div class="daily-detail-list-guide">위 카드를 누르면 해당 명단이 표시됩니다.</div>
        <div class="daily-detail-panel" data-group="newPatient">${renderDailyDetailGroup('초진', groups.newPatient, () => '초진')}</div>
        <div class="daily-detail-panel" data-group="reinitial">${renderDailyDetailGroup('재초진', groups.reinitial, () => '재초진')}</div>
        <div class="daily-detail-panel" data-group="age65">${renderDailyDetailGroup('65세 이상', groups.age65, () => '65세 이상')}</div>
        <div class="daily-detail-panel" data-group="pharma">${renderDailyDetailGroup('약침 시행', groups.pharma, () => '약침')}</div>
        <div class="daily-detail-panel" data-group="pharmaPackage">${renderDailyDetailGroup('약침 패키지 차감', groups.pharmaPackage, () => '패키지에서 차감')}</div>
        <div class="daily-detail-panel" data-group="chuna">${renderDailyDetailGroup('추나(단추/복추)', groups.chuna, item => item.chunaLabel)}</div>
        <div class="daily-detail-panel" data-group="noncovered">${renderDailyDetailGroup('비급여 금액', groups.noncovered, item => `${item.categoryLabel} · ${Number(item.amount).toLocaleString()}원`)}</div>
        <div class="daily-detail-panel" data-group="auto">${renderDailyDetailGroup('자동차보험(자보)', groups.auto, item => item.insuranceLabel)}</div>
        <div class="daily-detail-panel" data-group="type1">${renderDailyDetailGroup('1종', groups.type1, item => item.insuranceLabel)}</div>
        <div class="daily-detail-panel" data-group="type2">${renderDailyDetailGroup('2종', groups.type2, item => item.insuranceLabel)}</div>
        ${renderDailyDetailFinance(details)}`;
      status.textContent = `${date} 조회 완료 · 방문순`;
    } catch (error) {
      status.textContent = error?.message || String(error);
    } finally {
      button.disabled = false;
    }
  }
  window.loadDailyPatientDetails = loadDailyPatientDetails;
  window.closeDailyPatientDetails = closeDailyPatientDetails;
  window.showDailyDetailGroup = showDailyDetailGroup;
  const dailyDetailDateInput = document.getElementById('dailyDetailDate');
  if (dailyDetailDateInput && !dailyDetailDateInput.value) {
    dailyDetailDateInput.value = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  }
  dailyDetailDateInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') loadDailyPatientDetails();
  });

  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeDailyPatientDetails(); });
})();
