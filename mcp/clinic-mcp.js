'use strict';
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { descriptions, projectReport } = require('./report-tools');
const valid = (d) =>
  /^(19|20)\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const date = z.string().refine(valid, 'YYYY-MM-DD 형식의 날짜가 필요합니다.');
const schema = z.strictObject({
  period: z
    .enum(['day', 'week', 'month', 'quarter', 'year', 'custom'])
    .optional()
    .describe('기본 직전 완료 주. day 직전 진료예정일, month/quarter 지난 달/분기, year 올해 어제까지'),
  anchor: date.optional().describe('원하는 기간 안 날짜. week는 월~일, 진행 중인 달·분기·연도는 어제까지'),
  start: date.optional(),
  end: date.optional(),
  groupBy: z.enum(['day', 'week', 'month']).optional()
});
function response(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}
const failed = (text) => ({ isError: true, content: [{ type: 'text', text }] });
function createServer(load, remote) {
  const server = new McpServer(
    { name: 'clinic-reports', version: '1.0.0' },
    {
      instructions:
        '한국어로 작성. 첫 줄에 기간과 누락을 명시. 날짜는 한국. 금액 원, Pct는 %. null·suppressed(소표본)·누락은 0이 아님. money.complete=false면 기록 소계로 표시하고 증감 단정 금지. missing은 휴진 확인, partial은 하루 전체 진료비 공란이므로 날짜를 알림. 일부 금액 공란은 0원으로 집계되며 경고하지 않음. 예약 미확인은 노쇼 아님. 초진 당일 포함 21일, 처방만 제외. selectedCohort는 해당 초진 기간, shiftedCohort는 21일 앞당긴 초진 기간. 예약은 이후 7일 명단, 확정 시점 미상. 신호등은 직전 치료에 대한 재내원 응답. 인과 단정 금지.'
    }
  );
  for (const [tool, description] of Object.entries(descriptions)) {
    server.registerTool(
      tool,
      {
        description: description + '. start와 end를 함께 지정하면 366일 이내 맞춤 기간.',
        inputSchema: schema,
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      async (args) => {
        if ((args.start || args.end) && (!args.start || !args.end || args.anchor))
          return failed('시작일과 종료일을 함께 지정하세요. 기준일과 함께 쓸 수 없습니다.');
        try {
          if (remote) return response(await remote(tool, args));
          const read = load || require('../server/report-stats').readReport;
          return response(projectReport(read(args), tool));
        } catch {
          if (remote) return failed('원격 조회 실패. 기간(최대 366일), 서버 연결, 인증 설정을 확인하세요.');
          return failed('기간(최대 366일), 로컬 DB 및 암호화 키를 확인하세요.');
        }
      }
    );
  }
  return server;
}
if (require.main === module)
  createServer(null, process.argv.includes('--remote') ? require('./remote-client').query : null)
    .connect(new StdioServerTransport())
    .catch(() => {
      process.exitCode = 1;
    });
module.exports = { createServer, projectReport, descriptions };
