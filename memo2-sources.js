  // 메모2 줄 출처는 메모2 글자 안에 줄 앞 원문자로 저장한다: ㉧ 원장실, ㉥ 베드, ㉢ 데스크, ㉠ 환자관리.
  // 원문자가 없는 줄은 예전 메모(출처 모름)로 보고 회색으로 보여준다.
  // 입력칸에는 원문자를 뺀 글자만 보여주고, 저장할 때 줄마다 다시 붙인다.
  const MEMO2_SOURCE_INFO = {
    doctor: { mark: '㉧', tag: '원', label: '원장실' },
    bed: { mark: '㉥', tag: '베', label: '베드' },
    care: { mark: '㉠', tag: '관', label: '환자관리' },
    desk: { mark: '㉢', tag: '데', label: '데스크' }
  };
  const MEMO2_MARK_SOURCES = { '㉠': 'care', '㉧': 'doctor', '㉥': 'bed', '㉢': 'desk' };

  function normalizeMemo2Text(value = '') {
    return String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')
      .trim();
  }

  function parseMemo2Lines(value = '') {
    const text = normalizeMemo2Text(value);
    if (!text) return [];
    return text.split('\n').map(line => {
      const s = MEMO2_MARK_SOURCES[line.charAt(0)] || '';
      return { t: s ? line.slice(1) : line, s };
    });
  }

  function composeMemo2Lines(lines = []) {
    return normalizeMemo2Text(lines.map(line => `${MEMO2_SOURCE_INFO[line.s]?.mark || ''}${line.t}`).join('\n'));
  }

  function stripMemo2Marks(value = '') {
    return parseMemo2Lines(value).map(line => line.t).join('\n');
  }

  // 새 메모2 글자에 원문자를 붙인다. 원래 있던 줄(내용이 같은 줄)은 원래 원문자를 그대로 두고,
  // 새로 쓰거나 고친 줄에만 지금 입력한 곳의 원문자를 붙인다. 이미 원문자가 있는 줄은 그대로 둔다.
  function markMemo2Text(previous = '', next = '', inputSource = '') {
    const src = MEMO2_SOURCE_INFO[inputSource] ? inputSource : '';
    const pool = parseMemo2Lines(previous).map(line => ({ ...line, used: false }));
    const lines = parseMemo2Lines(next).map(line => {
      if (line.s) return line;
      const hit = pool.find(item => !item.used && item.t === line.t);
      if (hit) {
        hit.used = true;
        return { t: line.t, s: hit.s };
      }
      return { t: line.t, s: src };
    });
    return composeMemo2Lines(lines);
  }

  function renderMemo2LinesHtml(lines = [], { compact = false } = {}) {
    if (!lines.length) return '';
    return `<span class="memo2-lines${compact ? ' memo2-lines--compact' : ''}">${lines.map(line => {
      const info = MEMO2_SOURCE_INFO[line.s];
      if (!info) return `<span class="memo2-line memo2-line--legacy">${escapeMemo2Html(line.t) || '&nbsp;'}</span>`;
      return `<span class="memo2-line memo2-line--${line.s}" title="${info.label}에서 입력"><span class="memo2-src-tag">${info.tag}</span>${escapeMemo2Html(line.t) || '&nbsp;'}</span>`;
    }).join('')}</span>`;
  }

  function escapeMemo2Html(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }
