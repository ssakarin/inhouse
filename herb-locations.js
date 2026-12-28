"use strict";
// 사진 정면 기준. 공백은 서랍 경계, /는 같은 서랍의 라벨. ?는 판독 보류.
const cabinetRows = {
  A: [
    "택란 가자/육두구 산조인 산사 소백피 백합",
    "영지/백지 조구등 상심자 방기 백급 백질려",
    "포황 곡기생/상기생 잠강활/여정실 상표초 해동피 저실자",
    "자완 천마 단삼 유근피 석창포 진교",
    "야교등/관동화 사삼 사상자 상백피 산약 연자육",
    "갈근 속단 시호 승마 마황 백모근/원지",
    "화피 계지 대황 맥문동 오미자 황금",
  ],
  B: [
    "지유 백부자 쇄양 천오 질려/구자 측백",
    "구척 삼릉/봉출 익지인 아교 자노아/애엽 홍화",
    "남성 마황근/계내금 목향 후박 갱미 희첨",
    "신이 청피 백두구 두충 백과/강황/지구자 파고지",
    "신곡 노근/자감초 백편두 하수오 지각 지실",
    "갈화 감초 적작약 오약 황백 세신",
    "백출 당귀 작약 향부자 백자인/부자 지부자/소목",
  ],
  C: [
    "조각자 석곡/부평 포공영 나복자 길경",
    "고량강 금앵자/소엽 녹각 백렴 양총피/마가목",
    "지골피 합환피 토사자 상지 천우슬/해표초",
    "계혈등/구기자 목통 연조미후도/소자 산수유 강활 독활",
    "치자 황련 차전자 절패모/패모 목단피 인동",
    "금은화 복신 자오가(가시오가피)/대계 포도근(머루근)/맥아 연교 복분자",
    "망초/괴화 구인/건지황 송절/천화분 백강잠/백개자 토창출/지모 저령",
  ],
  D: [
    "황기 진피 당귀미 육계 창이자",
    "창출 복령 토복령(발계)/적복령 산두근/천궁 선퇴",
    "숙지황 음양곽/곽향 고삼/만형자 사간/백선피 패장",
    "구판 상황 오가피 장엽대황/익모초 우방자 담두시",
    "진주모/교맥/황정/소회향 당삼 울금/부소맥 백부근 홍맥 호박",
    "미후등 앵도육 송화분 오매 비해/검인 석고/활석",
    "별갑/석결명/흑축 위령선 저두강/용골/모려 파극 인진/초과 현호색/도인",
  ],
};

const coldStorage = {
  "냉장 1층": "천문동 산조인 행인 (회)우슬 괄루인 지황 방풍 원지",
  "냉장 2층": "도인 구기자 목향 산사 목과(모과) (키위)미후도 백편두 아삼(토천호) 개자 결명자 맥아 옥죽 저두강",
  "냉장 3층": "인삼 전호 고본 현삼 의인 건율 대복피 택사 국화 천궁 백지 지모 관동화 천화분 상심자 원장",
  "냉장 옆문": "반하 사인 용안육 건강 호도육 전충 디톡스 체감환 청심원 경옥고(벌크)",
  "냉동": "대추 소화제",
};

// 한자는 현재 라벨의 검색어로만 사용한다.
const hanjaByName = {
  부평:"浮萍",
  택란:"澤蘭", 가자:"訶子", 육두구:"肉豆蔲", 산조인:"酸棗仁", 산사:"山査",
  건강:"乾薑", 포공영:"蒲公英", 백지:"白芷", 방기:"防己", 백급:"白芨",
  상기생:"桑寄生", 창이자:"蒼耳子", 해동피:"海桐皮", 전호:"前胡", 자완:"紫菀",
  천마:"天麻", 고삼:"苦蔘", 단삼:"丹蔘", 석창포:"石菖蒲", 진교:"秦艽",
  관동화:"款冬花", 사삼:"沙蔘", 모과:"木瓜", 상백피:"桑白皮", 석곡:"石斛",
  연육:"蓮肉", 갈근:"葛根", 속단:"續斷", 시호:"柴胡", 승마:"升麻",
  마황:"麻黃", 원지:"遠志", 계지:"桂枝", 대황:"大黃", 맥문동:"麥門冬",
  오미자:"五味子", 황금:"黃芩", 결명자:"決明子", 백부자:"白附子", 쇄양:"鎖陽",
  상지:"桑枝", 질려:"蒺藜", 구자:"韮子", 측백엽:"側柏葉", 삼릉:"三稜",
  봉출:"蓬朮", 음양곽:"淫羊藿", 아교:"阿膠", 홍화:"紅花", 남성:"南星",
  계내금:"鷄內金", 대복피:"大腹皮", 방풍:"防風", 신이:"辛夷", 청피:"靑皮",
  백강잠:"白殭蠶", 강황:"薑黃", 울금:"鬱金", 신곡:"神曲", 길경:"桔梗",
  백편두:"白扁豆", 사상자:"蛇床子", 지각:"枳殼", 지실:"枳實", 갈화:"葛花",
  적작약:"赤芍藥", 오약:"烏藥", 황백:"黃柏", 세신:"細辛", 비해:"萆薢",
  천문동:"天門冬", 행인:"杏仁", 백자인:"柏子仁", 부자:"附子", 지부자:"地膚子",
  소목:"蘇木", 반하:"半夏", 산약:"山藥", 인삼:"人蔘", 당귀:"當歸",
  인진:"茵陳", 곽향:"藿香", 감초:"甘草", 사인:"砂仁", 자감초:"炙甘草",
  택사:"澤瀉", 소엽:"蘇葉", 두충:"杜仲", 백출:"白朮", 고본:"藁本",
  목통:"木通", 백개자:"白芥子", 소자:"蘇子", 강활:"羌活", 독활:"獨活",
  치자:"梔子", 황련:"黃連", 차전자:"車前子", 패모:"貝母", 목단피:"牧丹皮",
  맥아:"麥芽", 연교:"連翹", 복분자:"覆盆子", 토사자:"兎絲子", 황기:"黃芪",
  진피:"陳皮", 육계:"肉桂", 목향:"木香", 창출:"蒼朮", 백복령:"白茯苓",
  천궁:"川芎", 애엽:"艾葉", 숙지황:"熟地黃", 향부자:"香附子", 후박:"厚朴",
  산수유:"山茱萸", 구기자:"枸杞子", 구판:"龜板", 별갑:"鱉甲", 해표초:"海螵蛸",
  오가피:"五加皮", 익모초:"益母草", 구척:"狗脊", 황정:"黃精", 소회향:"小茴香",
  금앵자:"金櫻子", 백부:"百部", 오매:"烏梅", 인동:"忍冬", 만형자:"蔓荊子",
  현삼:"玄蔘", 백과:"白果", 의이인:"薏苡仁", 파극천:"巴戟天", 작약:"芍藥",
  지황:"地黃", 괄루인:"瓜蔞仁", 조구등:"釣鉤藤", 복령:"茯苓", 영지:"靈芝",
  백합:"百合", 나복자:"萊菔子", 상심자:"桑椹子", 대추:"大棗",
};
const benchStorage = {
  "제작대 상자칸 상단":"활석 석결명 용골 모려 해표초 석고 녹각",
  "제작대 오른쪽 상단":"야관문 한련초 죽여 청호 포공영 선퇴 형개 삼백초 박하 상엽 비파엽 하고초 광곽향 산장 와송 자소엽 번행초 어성초 대계초 배초향",
  "제작대 상자칸 하단":"숙지황 영지 진주모 부소맥 사원자 저실자 지부자 오미자 산수유",
};
const aliases = {
  해표초:["오적골"],
  소엽:["자소엽","紫蘇葉"], 자소엽:["소엽","紫蘇葉"],
  "토복령(발계)":["토복령","발계"],
  "자오가(가시오가피)":["자오가","가시오가피"], "포도근(머루근)":["포도근","머루근"],
  "(회)우슬":["회우슬","우슬"], "목과(모과)":["목과","모과"],
  "(키위)미후도":["미후도","키위"], "아삼(토천호)":["아삼","토천호"],
  "경옥고(벌크)":["경옥고"], 복령:["백복령"], 의인:["의이인"], 연자육:["연육"],
  괄루인:["과루인"], 파극:["파극천"], 측백:["측백엽"],
};
const locationsByHerb = new Map();
function registerHerb(name, code) {
  if (name.endsWith("?") || name==="미정") return;
  for (const label of [name,...(aliases[name] || [])]) {
    for (const key of [label,hanjaByName[label]].filter(Boolean)) {
      if (!locationsByHerb.has(key)) locationsByHerb.set(key, new Set());
      locationsByHerb.get(key).add(code);
    }
  }
}
function registerShelves(storage) {
  for (const [shelf, names] of Object.entries(storage)) {
    for (const name of names.split(" ")) registerHerb(name,shelf+"|"+name);
  }
}
// Set 등록 순서대로 제작대 → 약장 → 냉장고 위치를 표시한다.
registerShelves(benchStorage);
// 좌우가 명확한 라벨만 L/R로 구분한다.
const splitDrawers = new Set(["A-1-2","A-6-6","B-2-2","B-5-2","B-7-5","B-7-6","D-2-4","D-3-4","D-5-3","D-6-6","D-7-6"]);
const herbDrawers = [];
for (const [block, rows] of Object.entries(cabinetRows)) {
  rows.forEach((row,r)=>row.split(" ").forEach((cell,c)=>{
    const names=cell.split("/");
    names.forEach((name,i)=>{
      const side=splitDrawers.has(block+'-'+(r+1)+'-'+(c+1)) ? "LR"[i] : "";
      const code=block+"-"+(r+1)+"-"+(c+1)+side;
      herbDrawers.push([code,name,hanjaByName[name]]);
      registerHerb(name,code+"|"+name);
    });
  }));
}
registerShelves(coldStorage);
for (const name of ["활석","석결명","용골","모려","해표초","석고"]) {
  for (const label of [name,...(aliases[name] || [])]) {
    for (const form of [label+"가루",label+"(가루)","(가루)"+label]) {
      registerHerb(form,"제작대 상자칸 상단|"+name);
    }
  }
}
function herbLocations(name, index=locationsByHerb) {
  const input = String(name ?? "").normalize("NFC")
    .replace(/\s+/g, "").replace(/（/g, "(").replace(/）/g, ")");
  // (회)우슬처럼 괄호가 정식 표기에 포함된 이름을 먼저 찾는다.
  const exact = index.get(input);
  if (exact) return [...exact];

  const pair = /^([^()]+)\(([^()]+)\)$/.exec(input);
  if (!pair) return [];
  const outer = index.get(pair[1]);
  const inner = index.get(pair[2]);
  if (!outer || !inner) return [];
  // 같은 서랍의 서로 다른 약재를 구분하기 위해 위치와 라벨을 모두 비교한다.
  return [...outer].filter(key => inner.has(key));
}
function herbLocation(name) {
  return herbLocations(name).map(key=>key.split("|")[0]).join(" · ") || "미정";
}

const defaultStorage = new Map();
for(const [level,names] of Object.entries(benchStorage))defaultStorage.set(level,names.split(" "));
defaultStorage.set("제작대 오른쪽 하단",[]);
for(const [code,name] of herbDrawers){
  if(!defaultStorage.has(code))defaultStorage.set(code,[]);
  defaultStorage.get(code).push(name);
}
for(const [level,names] of Object.entries(coldStorage))defaultStorage.set(level,names.split(" "));

function storageName(name){
  return name.normalize("NFC").replace(/\s+/g,"").replace(/（/g,"(").replace(/）/g,")");
}
function validStorageChange(code,names){
  return defaultStorage.has(code) && Array.isArray(names) && names.length<=60 &&
    names.every(name=>typeof name==="string" && name===name.trim() && name.length<=40 &&
      /^[\p{L}\d -]*(?:[(（][\p{L}\d -]+[)）][\p{L}\d -]*)?$/u.test(name) && /\p{L}/u.test(name)) &&
    new Set(names.map(storageName)).size===names.length;
}
function storageLayout(changes={}){
  const byCode=new Map(), index=new Map();
  // 기본 라벨별 검색어를 보존하되 원래 칸에만 연결된 가루 표기는 구분한다.
  const terms=new Map();
  for(const [term,keys] of locationsByHerb)for(const key of keys){
    if(!terms.has(key))terms.set(key,[]);
    terms.get(key).push(term);
  }
  for(const [code,original] of defaultStorage){
    const names=changes[code]??original;
    byCode.set(code,names);
    for(const name of names){
      const key=code+"|"+name, normal=storageName(name);
      const words=new Set([normal]);
      const known=herbLocations(normal);
      for(const source of known){
        for(const term of terms.get(source)??[]){
          if(!term.includes("가루") || source.startsWith(code+"|") || normal.includes("가루"))words.add(term);
        }
      }
      if(!known.length){
        const pair=/^([^()]+)\(([^()]+)\)$/.exec(normal);
        if(pair && pair[2]!=="가루"){words.add(pair[1]);words.add(pair[2]);}
      }
      for(const word of words){
        if(!index.has(word))index.set(word,new Set());
        index.get(word).add(key);
      }
    }
  }
  const resolve=name=>herbLocations(name,index);
  function search(query){
    const term=storageName(query);
    if(!term)return [];
    const exact=resolve(term);
    if(exact.length)return exact;
    const matches=new Set();
    for(const [label,keys] of index)if(label.includes(term))for(const key of keys)matches.add(key);
    return [...matches];
  }
  function display(name){
    return [...new Set(resolve(name).map(key=>key.split("|")[0]))].join(" · ") || "미정";
  }
  return {byCode,resolve,search,display};
}
if (typeof module !== "undefined") module.exports = {herbLocation, herbLocations, herbDrawers, cabinetRows, coldStorage,validStorageChange,defaultStorage,storageLayout};
