"use strict";
let formulaEnabled = false;

// 상세정보 위에 팝업으로 연다. 저장하면 닫고 done(새 처방, 안내 문구)을 부른다. 취소하면 상세정보가 그대로 남는다.
function openFormula(p, done) {
  if (saving || loading) return;
  const old = p.formula, dialog = $("formulaDialog");
  let touched = false;
  const cancel = () => {
    if (!saving && (!touched || confirm("입력한 약재 구성을 버릴까요?"))) dialog.close();
  };
  function show(title, html) {
    dialog.innerHTML = '<div class="row"><b id="formulaTitle">'+esc(title)+'</b><button type="button" class="push rx-cancel">닫기</button></div>'+
      html+'<p class="error" id="formulaError" role="alert"></p>';
    dialog.querySelectorAll(".rx-cancel").forEach(button => button.onclick = cancel);
    dialog.oncancel = event => { event.preventDefault(); cancel(); };
    // 닫힘 알림은 늦게 올 수 있어, 그사이 다시 연 창의 내용은 지우지 않는다.
    dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  async function send(payload, message) {
    if (saving || loading) return;
    saving = true;
    dialog.inert = true;
    $("formulaError").textContent = "";
    try {
      await api("save", payload);
      await load();
      const updated = data.find(x => x.key === p.key && x.patient === p.patient && x.rev === p.rev+1);
      if (!updated) throw Error("저장했습니다. 최신 내용은 처방을 다시 열어 확인해 주세요.");
      dialog.close();
      done(updated, message);
    } catch (error) { $("formulaError").textContent = error.message; }
    finally { saving = false; dialog.inert = false; }
  }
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
    const add = (action,label,message,result) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.action = action;
      button.onclick = () => {
        if (loading || saving || !confirm(p.name+" #"+p.chart+" · "+p.brewed+" · "+old.name+"\n"+message)) return;
        const stockMode=action==="reopenFormula"&&old.stockUsage?.some(x=>x.used.length)
          ? (confirm("차감한 약재를 전량 실제 재고로 돌려놓았나요?\n확인: 전량 반환 후 재완료 시 다시 차감\n취소: 기존 차감 유지, 같은 처방 재완료 시 추가 차감 없음\n일부만 반환했다면 취소 후 재고 실사로 보정하세요.")?"return":"keep"):"keep";
        send({action, key:p.key, patient:p.patient, rev:p.rev, version:p.version,stockMode,
          confirmed:true, discardProgress:action==="deleteFormula"},result);
      };
      actions.append(button);
    };
    if (old.template) add("removeTemplate","기본 처방 해제",
      "기본 처방 목록에서만 제외할까요? 현재 저장된 구성과 준비 상태는 유지됩니다. 저장하지 않은 수정은 사라집니다.","기본 처방에서 제외했습니다.");
    if (old.discardedAt) { $("formulaEditor").append(actions); return; }
    if (old.shippedAt) {
      const restore=old.shipmentUndo && p.ship===old.shipmentUndo.after;
      add("undoShipment","발송 완료 취소","발송 대기로 되돌릴까요? 실제 배송은 취소되지 않습니다.\n"+
        (restore?"발송일과 자동 변경된 연락일을 복원합니다. 별도 수정하거나 완료한 연락은 유지합니다.":"복원할 이전 일정이 없거나 발송일이 수정되어 현재 일정을 유지합니다."),
        "발송 대기로 되돌렸습니다.");
    } else if (old.brewFinishedAt) {
      add("undoBrew","탕전 완료 취소","약재 차감을 유지하고 탕전 중으로 되돌릴까요?","탕전 중으로 되돌렸습니다.");
    } else if (old.completedAt) {
      add("reopenFormula","약재 담기 완료 취소","기존 약재 체크를 유지한 채 조제 대기 목록으로 되돌릴까요?","조제 대기로 되돌렸습니다.");
    } else {
      const warning = "태블릿에서 약재를 담고 있는지 확인해 주세요. 기기에 저장된 체크도 사라집니다.\n";
      add("deleteFormula","약재 구성 삭제",warning+"저장한 약재 구성을 삭제하고 태블릿 대기 목록에서 제거할까요?"+
        (old.template?" 기본 처방에서도 제외됩니다.":"")+"\n환자관리 기록은 유지됩니다. 삭제한 구성은 복구할 수 없습니다.","약재 구성을 삭제했습니다.");
    }
    $("formulaEditor").append(actions);
  }
  if (old?.completedAt) {
    show(title,context+'<div id="formulaEditor"><b>'+esc(old.name)+' · '+old.items.length+'종 · '+old.grams+
      'g</b><p>약재 담기 완료 · '+new Date(old.completedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})+
      (old.brewFinishedAt?'<br>탕전 완료 · '+new Date(old.brewFinishedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):old.brewStartedAt&&!old.discardedAt?'<br>탕전 중':'')+
      (old.discardedAt?'<br>폐기 종료 · '+new Date(old.discardedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):'')+
      (old.shippedAt?'<br>발송 완료 · '+new Date(old.shippedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):old.awaitingShipment?'<br>발송 대기':'')+
      '</p>'+old.items.map(x=>'<div class="info">'+esc(x.herb)+'　<b>'+x.grams+'g</b></div>').join("")+original+'</div>');
    addActions();
    return;
  }
  show(title,context+`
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
      <div class="rx-buttons"><button type="submit" class="primary" id="rxSave">저장하고 조제 대기에 표시</button><button type="button" class="rx-cancel">취소</button></div>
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
  $("formulaEditor").addEventListener("input", () => { touched = true; });
  $("formulaEditor").onsubmit = event => {
    event.preventDefault();
    const result = parseFields();
    if (!result.name || result.errors.length || !confirmBox.checked || $("rxSave").disabled) return;
    const reset = !!old && (old.name !== result.name || JSON.stringify(old.items)!==JSON.stringify(result.items));
    if (reset && !confirm("구성을 변경하면 태블릿에서 확인한 약재가 모두 초기화됩니다. 계속할까요?")) return;
    send({action:"formula", key:p.key, rev:p.rev, version:p.version, patient:p.patient,
      source:combined(), original:savedOriginal || nameInput.value.trim()+"\n"+(rawIngredients || source.value.trim()),
      template:$("rxTemplate").checked, confirmed:true, reset},"약재 구성을 저장했습니다.");
  };
  preview();
  addActions();
}
