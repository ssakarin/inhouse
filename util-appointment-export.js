(() => {
  // 예약 내역 저장: '예약 불러오기'가 읽는 열 구성 그대로 엑셀로 내보낸다.
  function initializeAppointmentExport() {
    const day = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(Date.now() + offset * 86400000));
    document.getElementById('appointmentExportStart').value ||= day(0);
    document.getElementById('appointmentExportEnd').value ||= day(30);
  }
  window.exportAppointments = async () => {
    const button = document.getElementById('appointmentExportBtn');
    const status = document.getElementById('appointmentExportStatus');
    const show = message => { status.textContent = message; status.hidden = false; };
    const start = document.getElementById('appointmentExportStart').value;
    const end = document.getElementById('appointmentExportEnd').value;
    if (!AppointmentImport.validDate(start) || !AppointmentImport.validDate(end) || start > end || Date.parse(end) - Date.parse(start) > 365 * 86400000) {
      show('시작일·종료일을 확인해주세요. 기간은 최대 366일입니다.'); return;
    }
    button.disabled = true;
    show('예약 내역을 불러오는 중…');
    try {
      const response = await fetch(`/api/appointments/upcoming?${new URLSearchParams({ start, end })}`, { cache: 'no-store' });
      if (!response.ok) throw Error(response.status === 401 ? '진료보드에 다시 로그인해주세요.' : `예약 조회 실패 (${response.status})`);
      const { rows, skipped } = AppointmentImport.exportRows(await response.json());
      const skippedText = skipped.length ? ` · 차트번호 등이 맞지 않아 제외 ${skipped.length}건: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ' 외' : ''}` : '';
      if (rows.length === 1) { show(`선택 기간에 저장할 예약이 없습니다.${skippedText}`); return; }
      const XLSX = await import('./vendor/xlsx/0.18.5/xlsx.mjs');
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      sheet['!cols'] = [{ wch: 13 }, { wch: 9 }, { wch: 12 }, { wch: 12 }, { wch: 40 }, { wch: 10 }];
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, '예약내역');
      // 불러오기와 같은 검사를 통과한 파일만 저장한다.
      AppointmentImport.parseWorkbook(XLSX, workbook);
      const filename = `예약내역_${start}_${end}.xlsx`;
      XLSX.writeFile(workbook, filename);
      const days = new Set(rows.slice(1).map(row => row[0])).size;
      show(`저장 완료 · ${days}일 · 예약 ${rows.length - 1}건 · ${filename}${skippedText}`);
    } catch (error) { show(`예약 내역 저장 실패 · ${error.message}`); }
    finally { button.disabled = false; }
  };

  initializeAppointmentExport();
})();
