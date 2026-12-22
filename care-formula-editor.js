"use strict";
let formulaEnabled = false;

function formulaButton(p,i) {
  if (!formulaEnabled || !p.patient || p.changed) return "";
  const f = p.formula;
  const status = !f ? "＋ 약재 입력" : f.completedAt ? "조제 완료" : "준비 " + f.checked.length + "/" + f.items.length;
  const summary = f ? esc(f.name) + " · " + f.grams + "g · " : "";
  return '<button type="button" class="rx-link ' + (f ? f.completedAt ? "ready" : "active" : "") +
    '" onclick="openFormula('+i+')">' + summary + status + '</button>';
}

function openFormula(index) {
  if (saving || loading) return;
  const p = shown[index][0], old = p.formula;
  const previous = data.filter(x => x.patient === p.patient && x.formula && x.key !== p.key &&
    x.brewed <= p.brewed).sort((a,b) => b.brewed.localeCompare(a.brewed) ||
      b.formula.updatedAt.localeCompare(a.formula.updatedAt));
  const templates = data.filter(x => x.formula?.template && x.key !== p.key);
  const choices = [...previous, ...templates];
  const option = (x,i,label) => '<option value="'+i+'">'+label+' · '+esc(x.formula.name)+' · '+x.formula.grams+'g</option>';
  const title = p.name+"  #"+p.chart+" · 약재 구성";
  const context = '<p class="sub">탕전일 '+esc(p.brewed)+'　'+esc(p.rx)+' '+esc(p.pack)+'</p>';
  const original = old ? '<details><summary>저장한 원문</summary><pre>'+esc(old.original)+'</pre></details>' : "";
  function addActions() {
    if (!old) return;
    const actions = document.createElement("div");
    actions.className = "formula-actions";
    const add = (action,label,message) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.action = action;
      button.onclick = () => {
        if (loading || saving || !confirm(p.name+" #"+p.chart+" · "+p.brewed+" · "+old.name+"\n"+message)) return;
        post({action, key:p.key, patient:p.patient, rev:p.rev, version:p.version,
          confirmed:true, discardProgress:action==="deleteFormula" && old.checked.length>0});
      };
      actions.append(button);
    };
    if (old.template) add("removeTemplate","기본 처방 해제",
      "기본 처방 목록에서만 제외할까요? 현재 저장된 구성과 준비 상태는 유지됩니다. 저장하지 않은 수정은 사라집니다.");
    if (old.completedAt) {
      add("reopenFormula","조제 완료 취소","기존 약재 체크를 유지한 채 조제 대기 목록으로 되돌릴까요?");
    } else {
      const warning = old.checked.length ? "조제 중입니다. "+old.checked.length+"/"+old.items.length+"종의 준비 체크도 삭제됩니다.\n" : "";
      add("deleteFormula","약재 구성 삭제",warning+"저장한 약재 구성을 삭제하고 태블릿 대기 목록에서 제거할까요?"+
        (old.template?" 기본 처방에서도 제외됩니다.":"")+"\n구글시트와 환자관리 기록은 유지됩니다. 삭제한 구성은 복구할 수 없습니다.");
    }
    $("formulaEditor").append(actions);
  }
  if (old?.completedAt) {
    modal(title,context+'<div id="formulaEditor"><b>'+esc(old.name)+' · '+old.items.length+'종 · '+old.grams+
      'g</b><p>조제 완료 · '+new Date(old.completedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})+
      '</p>'+old.items.map(x=>'<div class="info">'+esc(x.herb)+'　<b>'+x.grams+'g</b></div>').join("")+original+'</div>');
    addActions();
    return;
  }
  modal(title,context+`
    <form id="formulaEditor">
      ${choices.length ? '<label>불러오기<select id="rxCopy"><option value="">직접 입력</option>'+
        previous.map((x,i)=>option(x,i,"이전 처방 "+x.brewed)).join("")+
        templates.map((x,i)=>option(x,previous.length+i,"기본 처방")).join("")+'</select></label>' : ""}
      <label>처방명
        <input id="rxName" maxlength="80" required placeholder="예) 쌍화탕">
      </label>
      <label>약재 및 총량 (g)
        <textarea id="rxSource" rows="3" maxlength="6000" placeholder="당귀 50g, 지황100g"></textarea>
      </label>
      <small>쉼표 또는 줄바꿈으로 구분하세요. 첩수를 곱하지 않습니다.</small>
      <div id="rxIssues" class="error" role="alert"></div>
      <div class="summary"><b id="rxTotal" aria-live="polite"></b><button type="button" id="rxAdd">＋ 약재 추가</button></div>
      <div id="rxRows"></div>
      <p id="rxChanges"></p>
      ${original}
      <label class="check"><input type="checkbox" id="rxTemplate">기본 처방으로도 사용</label>
      <label class="check"><input type="checkbox" id="rxConfirm" required>환자와 약재별 총량을 확인했습니다.</label>
      <button type="submit" class="primary" id="rxSave">저장하고 조제 대기에 표시</button>
    </form>`);
  const nameInput = $("rxName"), source = $("rxSource"), rows = $("rxRows"), confirmBox = $("rxConfirm");
  let savedOriginal = old?.original || "", rawIngredients = "", base = previous[0]?.formula;
  // 저장 형식은 유지하고 한 줄로 저장된 이전 처방도 두 칸으로 나눈다.
  function fillFormula(f) {
    nameInput.value = f.name;
    source.value = f.source.normalize("NFC").trim().slice(f.name.length).trim().replace(/^[:：,，;、]/,"").trim();
  }
  if (old) fillFormula(old);
  const combined = () => nameInput.value.trim()+"\n"+source.value.trim();
  function parseFields() {
    const name = nameInput.value.trim().normalize("NFC");
    if (!source.value.trim()) return {name,items:[],errors:["약재와 총량을 입력해 주세요."]};
    const result = parseCareFormula((name || "미입력")+"\n"+source.value.trim());
    if (name && result.name !== name) result.errors.unshift("처방명에 약재나 구분 기호가 포함되어 있는지 확인해 주세요.");
    if (!name) result.name = "";
    return result;
  }
  $("rxTemplate").checked = !!old?.template;
  function summarize(result) {
    confirmBox.checked = false;
    const valid = !result.errors.length;
    $("rxSave").disabled = !valid || !result.name;
    $("rxIssues").textContent = source.value ? result.errors.join("\n") : "";
    $("rxTotal").textContent = valid ? (result.name ? result.name+" · " : "")+result.items.length+"종 · 총 "+result.grams+"g" : "약재 구성 확인";
    const changes = [];
    if (valid && base) {
      const before = new Map(base.items.map(x => [x.herb,x.grams]));
      for (const {herb,grams} of result.items) {
        if (!before.has(herb)) changes.push("추가 "+herb+" "+grams+"g");
        else if (before.get(herb)!==grams) changes.push(herb+" "+before.get(herb)+" → "+grams+"g");
        before.delete(herb);
      }
      for (const herb of before.keys()) changes.push("삭제 "+herb);
    }
    $("rxChanges").textContent = valid && base ? "이전 처방 "+base.name+" 대비 · "+(changes.join(" / ") || "약재와 총량 동일") : "";
  }
  function appendRow(x) {
    const row = document.createElement("div");
    row.className = "rx-item";
    row.innerHTML = '<input aria-label="약재명" placeholder="약재명" maxlength="50"><input aria-label="총량(g)" inputmode="decimal" placeholder="총량"><span>g</span><button type="button" aria-label="약재 삭제">×</button>';
    row.children[0].value = x.herb;
    row.children[1].value = x.grams;
    row.oninput = fromRows;
    row.lastElementChild.onclick = () => { row.remove(); fromRows(); };
    rows.append(row);
    return row;
  }
  function fromRows() {
    const lines = [...rows.children].map(row=>row.children[0].value.trim()+" "+row.children[1].value.trim()+"g");
    source.value = lines.join("\n");
    checkRows();
  }
  function checkRows() {
    const result = parseFields();
    if (result.items.length !== rows.children.length || [...rows.children].some((row,i) =>
      result.items[i]?.herb !== row.children[0].value.trim().normalize("NFC") ||
      !/^\d+(?:\.\d{1,3})?$/.test(row.children[1].value.trim()))) {
      result.errors.push("약재명과 숫자 용량을 각각 한 칸에 입력해 주세요.");
    }
    summarize(result);
  }
  function preview() {
    const result = parseFields();
    rows.replaceChildren();
    $("rxAdd").disabled = !!result.errors.length && !!source.value.trim();
    if (!result.errors.length) result.items.forEach(appendRow);
    summarize(result);
  }
  source.oninput = () => { savedOriginal = ""; rawIngredients = source.value.trim(); preview(); };
  nameInput.oninput = () => {
    if (rows.children.length) checkRows();
    else preview();
  };
  $("rxAdd").onclick = () => {
    const row = appendRow({herb:"",grams:""});
    fromRows();
    row.firstElementChild.focus();
  };
  if ($("rxCopy")) $("rxCopy").onchange = event => {
    const select = event.target;
    if (!select.value) return;
    const choice = choices[Number(select.value)];
    select.value = "";
    if (combined().trim() && !confirm("입력한 구성을 불러온 처방으로 바꿀까요?")) return;
    fillFormula(choice.formula);
    savedOriginal = choice.formula.source;
    rawIngredients = "";
    if (choice.patient === p.patient) base = choice.formula;
    preview();
  };
  $("formulaEditor").onsubmit = event => {
    event.preventDefault();
    const result = parseFields();
    if (!result.name || result.errors.length || !confirmBox.checked || $("rxSave").disabled) return;
    const reset = !!old?.checked.length && (old.name !== result.name || JSON.stringify(old.items)!==JSON.stringify(result.items));
    if (reset && !confirm("구성을 변경하면 태블릿에서 확인한 약재가 모두 초기화됩니다. 계속할까요?")) return;
    post({action:"formula", key:p.key, rev:p.rev, version:p.version, patient:p.patient,
      source:combined(), original:savedOriginal || nameInput.value.trim()+"\n"+(rawIngredients || source.value.trim()),
      template:$("rxTemplate").checked, confirmed:true, reset});
  };
  preview();
  addActions();
}
