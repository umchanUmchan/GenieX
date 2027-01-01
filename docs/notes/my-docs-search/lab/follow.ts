import { lab, isRight } from "./lab"; import { libraryQuery } from "<work>/GenieX/src/lib/library";
const D = `보일러가 고장 나면 누가 고쳐?|그럼 전구는?|lease|전구
전셋집 월세는 언제 내?|얼마야?|lease|65만 원
식기세척기 E4는 무슨 뜻이야?|E9는?|dishwasher|바닥에 물이 샘
식기세척기 보증 기간은?|모터는?|dishwasher|10년
식기세척기 표준 코스는 얼마나 걸려?|급속은?|dishwasher|35분
보험에서 입원비는 얼마나 나와?|통원은?|insurance|20만 원
보험금 청구는 어떻게 해?|언제까지 해야 돼?|insurance|3년이 지나면
통계학 강의 기말고사 비율은?|출석은?|syllabus|출석
가을 워크숍은 어디로 가?|몇 명이 가?|trip|38명
가을 워크숍 첫째 날 일정은?|둘째 날은?|trip|아침 산책
신제품 홍보 예산에서 영상 광고는 얼마야?|지하철은?|marketing-plan|1,600만 원
결제 오류는 왜 생겼어?|손실은 얼마였어?|incident|3,100만 원
결제 오류로 실패한 고객에게 보상했어?|재발 방지 대책은?|incident|예비 결제사
김치찌개 재료가 뭐야?|어떻게 끓여?|recipe|들기름
연말정산 자료는 언제까지 내?|환급은 언제 받아?|tax|환급금
공급 계약에서 대금 지급 기한은?|늦으면 이자는?|supplier-agreement|one percent
사내 프린터는 몇 층에 있어?|컬러는 몇 장까지 돼?|vpn-guide|100장
메일함 용량은 얼마야?|가득 차면 어떻게 돼?|vpn-guide|50GB`.split("\n");
const I = `김치찌개 재료가 뭐야?|주차비는 한 달에 얼마야?|parking|60,000원
보험금 청구는 어떻게 해?|워크숍 장소가 어디야?|trip|강릉
결제 오류는 왜 생겼어?|월세 보증금은 얼마야?|lease|5천만
식기세척기 E4는 무슨 뜻이야?|신규 회원 목표가 몇 명이야?|marketing-plan|2만 명
통계학 강의 기말고사 비율은?|VPN 프로그램 이름이 뭐야?|vpn-guide|SecureGate
전셋집 월세는 언제 내?|교수님 면담 시간은?|syllabus|화요일
가을 워크숍은 어디로 가?|결제 오류 때 실패한 주문은 몇 건이야?|incident|1,240건
사내 프린터는 몇 층에 있어?|연말정산 때 월세 공제 서류는?|tax|이체 내역
메일함 용량은 얼마야?|입원하면 얼마 받아?|insurance|80%
연말정산 자료는 언제까지 내?|식기세척기 급속 코스 시간은?|dishwasher|35분`.split("\n");
const l = lab(); await l.ready();
const how: Record<string, (b: string, q: string) => string> = { alone: (_, q) => q, both: (b, q) => `${b} ${q}`, short: (b, q) => (q.replace(/\s/g, "").length <= 12 ? `${b} ${q}` : q), short9: (b, q) => (q.replace(/\s/g, "").length <= 9 ? `${b} ${q}` : q) };
for (const [name, set] of [["follow", D], ["new", I]] as const) for (const [k, f] of Object.entries(how)) {
  let n1 = 0, n3 = 0, n8 = 0; const miss: string[] = [];
  for (const line of set) { const [b, q, doc, ev] = line.split("|");
    const { r } = await l.call({ do: "search", ...libraryQuery(q, [{ id: "", role: "user", content: b }]), question: f(b, q) });
    const at = r.hits.findIndex((h: any) => isRight({ kind: "", doc, q, ev }, h)); n1 += +(at === 0); n3 += +(at >= 0 && at < 3); n8 += +(at >= 0); if (at < 0) miss.push(q); }
  console.log(name, k, n1, n3, n8, "of", set.length, miss.join(" / "));
}
l.end();
