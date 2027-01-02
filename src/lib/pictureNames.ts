/**
 * Qwen3.5 4B sees what is in a picture, but often does not know what it is called in Korean: it
 * wrote "고래고래 (Great White Shark)" for a shark and "사자" for a tiger. Asked for the Korean of 241
 * everyday English nouns, it got 108 right. So it first names what it sees in English, which takes
 * a few words, and the app looks the Korean names up here and gives them to it with the question.
 */
import type { TargetMode } from "../types/studio";
import { isOneForAll } from "./storeLogic";

/** Asked first, about the picture of the question. The reply is not shown. */
export const NAME_THINGS =
  "List in English the main things in this picture, the most important first: at most three names, with commas and nothing else.";

/** Enough for three names; on a laptop CPU it takes under two seconds. */
export const NAME_TOKENS = 16;

/**
 * Words with two common meanings in pictures, which have two Korean words, are left out: beetle (with
 * it, a Volkswagen Beetle got a made-up name 5 times of 5 on a laptop), crane, bat, mouse, slide, pot,
 * bow, orange, cricket, kite, mole, calf, chick, lamb. "jaguar" and "puma" stay: the car and the
 * shoes are called the same. Where the other meaning shows in the words around it, see `OTHER_SENSE`.
 * Where the Korean for one thing depends on the kind, the usual word is given.
 */
const WORDS = `
shark 상어;whale 고래;orca 범고래;killer whale 범고래;dolphin 돌고래;seal 물범;sea lion 바다사자;walrus 바다코끼리;
manatee 매너티;jellyfish 해파리;stingray 가오리;octopus 문어;squid 오징어;cuttlefish 갑오징어;crab 게;hermit crab 소라게;
lobster 바닷가재;crayfish 가재;shrimp 새우;starfish 불가사리;sea urchin 성게;seahorse 해마;coral 산호;clam 조개;oyster 굴;
scallop 가리비;mussel 홍합;abalone 전복;turtle 거북;sea turtle 바다거북;tortoise 육지거북;goldfish 금붕어;koi 비단잉어;
carp 잉어;salmon 연어;tuna 참치;mackerel 고등어;eel 장어;clownfish 흰동가리;pufferfish 복어;frog 개구리;toad 두꺼비;
salamander 도롱뇽;lizard 도마뱀;chameleon 카멜레온;iguana 이구아나;snake 뱀;crocodile 악어;alligator 악어;dinosaur 공룡;
ostrich 타조;emu 에뮤;eagle 독수리;bald eagle 흰머리독수리;vulture 대머리수리;hawk 매;falcon 매;owl 올빼미;pelican 펠리컨;
flamingo 플라밍고;penguin 펭귄;swan 백조;goose 기러기;duck 오리;duckling 새끼 오리;mallard 청둥오리;mandarin duck 원앙;
crow 까마귀;raven 까마귀;magpie 까치;pigeon 비둘기;dove 비둘기;sparrow 참새;swallow 제비;robin 울새;parrot 앵무새;
parakeet 잉꼬;macaw 금강앵무;toucan 큰부리새;seagull 갈매기;gull 갈매기;heron 왜가리;egret 백로;stork 황새;ibis 따오기;
woodpecker 딱따구리;peacock 공작;turkey 칠면조;rooster 수탉;hen 암탉;chicken 닭;pheasant 꿩;quail 메추라기;
hummingbird 벌새;kingfisher 물총새;puffin 퍼핀;tiger 호랑이;lion 사자;lioness 암사자;leopard 표범;snow leopard 눈표범;
jaguar 재규어;cheetah 치타;lynx 스라소니;puma 퓨마;cat 고양이;kitten 새끼 고양이;dog 개;puppy 강아지;bear 곰;
polar bear 북극곰;brown bear 불곰;teddy bear 곰 인형;panda 판다;red panda 레서판다;wolf 늑대;fox 여우;hyena 하이에나;
raccoon 너구리;badger 오소리;weasel 족제비;ferret 페럿;otter 수달;beaver 비버;meerkat 미어캣;skunk 스컹크;deer 사슴;
reindeer 순록;elk 엘크;moose 말코손바닥사슴;antelope 영양;gazelle 가젤;elephant 코끼리;giraffe 기린;zebra 얼룩말;
rhinoceros 코뿔소;rhino 코뿔소;hippopotamus 하마;hippo 하마;camel 낙타;llama 라마;alpaca 알파카;bison 들소;buffalo 물소;
cow 소;bull 황소;ox 소;goat 염소;sheep 양;pig 돼지;piglet 새끼 돼지;wild boar 멧돼지;horse 말;
pony 조랑말;donkey 당나귀;gorilla 고릴라;chimpanzee 침팬지;monkey 원숭이;baboon 개코원숭이;orangutan 오랑우탄;
lemur 여우원숭이;koala 코알라;kangaroo 캥거루;platypus 오리너구리;sloth 나무늘보;armadillo 아르마딜로;anteater 개미핥기;
squirrel 다람쥐;chipmunk 줄무늬다람쥐;rabbit 토끼;bunny 토끼;hedgehog 고슴도치;porcupine 호저;hamster 햄스터;
guinea pig 기니피그;ladybug 무당벌레;ladybird 무당벌레;butterfly 나비;moth 나방;caterpillar 애벌레;dragonfly 잠자리;bee 벌;
honeybee 꿀벌;bumblebee 호박벌;wasp 말벌;ant 개미;grasshopper 메뚜기;praying mantis 사마귀;mantis 사마귀;
cicada 매미;firefly 반딧불이;mosquito 모기;spider 거미;scorpion 전갈;centipede 지네;snail 달팽이;slug 민달팽이;spider web 거미줄;cobweb 거미줄;
earthworm 지렁이;
sea otter 해달;sea cucumber 해삼;sea horse 해마;star fish 불가사리;cat fish 메기;lion fish 쏠배감펭;butterfly fish 나비고기;
whale shark 고래상어;tiger shark 뱀상어;elephant seal 코끼리물범;leopard seal 표범물범;mountain lion 퓨마;prairie dog 프레리도그;
flying fox 과일박쥐;flying squirrel 하늘다람쥐;chestnut horse 밤색 말;horse chestnut 마로니에;crab apple 꽃사과;
prickly pear 백년초;tiger lily 참나리;rainbow trout 무지개송어;zebra crossing 횡단보도;monkey bars 구름사다리;
rose 장미;sunflower 해바라기;tulip 튤립;cherry blossom 벚꽃;plum blossom 매화;lotus 연꽃;water lily 수련;lily pad 수련 잎;daisy 데이지;
dandelion 민들레;chrysanthemum 국화;cosmos flower 코스모스;forsythia 개나리;azalea 진달래;rhododendron 철쭉;hydrangea 수국;
lily 백합;lily of the valley 은방울꽃;orchid 난초;carnation 카네이션;lavender 라벤더;poppy 양귀비;iris flower 붓꽃;
magnolia 목련;camellia 동백꽃;hibiscus 히비스커스;morning glory 나팔꽃;peony 모란;violet flower 제비꽃;daffodil 수선화;
narcissus 수선화;wisteria 등나무꽃;clover 토끼풀;reed 갈대;silver grass 억새;maple leaf 단풍잎;maple tree 단풍나무;
ginkgo 은행나무;pine tree 소나무;pine cone 솔방울;palm tree 야자수;willow 버드나무;birch 자작나무;bamboo 대나무;
cactus 선인장;succulent 다육식물;fern 고사리;moss 이끼;ivy 담쟁이덩굴;mushroom 버섯;acorn 도토리;
strawberry 딸기;raspberry 산딸기;blueberry 블루베리;cherry 체리;apple 사과;peach 복숭아;persimmon 감;pear 배;
watermelon 수박;melon 멜론;grape 포도;plum 자두;apricot 살구;fig 무화과;pomegranate 석류;kiwi 키위;lemon 레몬;lime 라임;
tangerine 귤;mandarin orange 귤;grapefruit 자몽;pineapple 파인애플;banana 바나나;mango 망고;avocado 아보카도;coconut 코코넛;
cabbage 양배추;napa cabbage 배추;lettuce 상추;spinach 시금치;cucumber 오이;zucchini 애호박;pumpkin 호박;eggplant 가지;
carrot 당근;radish 무;potato 감자;sweet potato 고구마;onion 양파;green onion 파;scallion 파;garlic 마늘;ginger 생강;
corn 옥수수;broccoli 브로콜리;cauliflower 콜리플라워;tomato 토마토;cherry tomato 방울토마토;bell pepper 파프리카;
chili pepper 고추;perilla leaf 깻잎;bean sprout 콩나물;lotus root 연근;peanut 땅콩;walnut 호두;chestnut 밤;almond 아몬드;
pistachio 피스타치오;egg 달걀;fried egg 달걀프라이;tofu 두부;seaweed 김;rice 밥;fried rice 볶음밥;noodles 국수;
dumpling 만두;rice cake 떡;kimchi 김치;bibimbap 비빔밥;gimbap 김밥;kimbap 김밥;tteokbokki 떡볶이;bulgogi 불고기;
samgyeopsal 삼겹살;naengmyeon 냉면;japchae 잡채;ramen 라면;sushi 초밥;sashimi 회;steak 스테이크;sausage 소시지;
hot dog 핫도그;hamburger 햄버거;burger 햄버거;french fries 감자튀김;fried chicken 치킨;pizza 피자;spaghetti 스파게티;
pasta 파스타;sandwich 샌드위치;pretzel 프레첼;croissant 크루아상;bagel 베이글;pancake 팬케이크;waffle 와플;donut 도넛;
ice cream 아이스크림;guacamole 과카몰리;latte 라테;latte art 라테 아트;cappuccino 카푸치노;
umbrella 우산;parasol 파라솔;bicycle 자전거;tricycle 세발자전거;motorcycle 오토바이;scooter 스쿠터;stroller 유모차;
wheelchair 휠체어;wheelbarrow 손수레;shopping cart 쇼핑 카트;school bus 스쿨버스;fire truck 소방차;fire engine 소방차;
police car 경찰차;ambulance 구급차;garbage truck 쓰레기차;tow truck 견인차;snowplow 제설차;dump truck 덤프트럭;excavator 굴착기;
bulldozer 불도저;forklift 지게차;tractor 트랙터;helicopter 헬리콥터;fighter jet 전투기;airplane 비행기;drone 드론;
hot air balloon 열기구;sailboat 돛단배;rowboat 나룻배;canoe 카누;kayak 카약;ferry 여객선;submarine 잠수함;
steam locomotive 증기 기관차;high-speed train 고속 열차;cable car 케이블카;military tank 전차;
hourglass 모래시계;wristwatch 손목시계;alarm clock 자명종;scissors 가위;stapler 스테이플러;paper clip 클립;
screwdriver 드라이버;wrench 렌치;pliers 펜치;hammer 망치;handsaw 톱;axe 도끼;shovel 삽;rake 갈퀴;ladder 사다리;broom 빗자루;
dustpan 쓰레받기;mop 대걸레;bucket 양동이;watering can 물뿌리개;kettle 주전자;teapot 찻주전자;frying pan 프라이팬;
ladle 국자;spatula 뒤집개;whisk 거품기;cutting board 도마;chopsticks 젓가락;rice cooker 밥솥;refrigerator 냉장고;
microwave 전자레인지;vacuum cleaner 청소기;washing machine 세탁기;electric fan 선풍기;air conditioner 에어컨;
humidifier 가습기;hair dryer 헤어드라이어;candle 양초;lantern 등불;flashlight 손전등;light bulb 전구;
fire extinguisher 소화기;fire hydrant 소화전;thermometer 온도계;magnifying glass 돋보기;binoculars 쌍안경;
telescope 망원경;microscope 현미경;globe 지구본;abacus 주판;typewriter 타자기;violin 바이올린;cello 첼로;harp 하프;pipe organ 파이프 오르간;
trumpet 트럼펫;saxophone 색소폰;accordion 아코디언;flute 플루트;harmonica 하모니카;xylophone 실로폰;tambourine 탬버린;
seesaw 시소;carousel 회전목마;merry-go-round 회전목마;ferris wheel 대관람차;roller coaster 롤러코스터;
snowman 눈사람;scarecrow 허수아비;trampoline 트램펄린;jump rope 줄넘기;pool table 당구대;billiard table 당구대;
necklace 목걸이;earring 귀걸이;bracelet 팔찌;scarf 목도리;glove 장갑;mitten 벙어리장갑;slipper 슬리퍼;boot 부츠;
sandal 샌들;high heels 하이힐;raincoat 비옷;bow tie 나비넥타이;apron 앞치마;wig 가발;mask 마스크;crutch 목발;
hanging scroll 족자;folding screen 병풍;folding fan 부채;hammock 해먹;mosquito net 모기장;
lighthouse 등대;windmill 풍차;wind turbine 풍력 발전기;watermill 물레방아;waterfall 폭포;obelisk 오벨리스크;
viaduct 고가교;aqueduct 수도교;suspension bridge 현수교;stepping stones 징검다리;fountain 분수;pagoda 탑;
buddhist temple 절;palace 궁전;castle 성;gazebo 정자;greenhouse 온실;scaffolding 비계;traffic light 신호등;
crosswalk 횡단보도;street lamp 가로등;mailbox 우체통;manhole cover 맨홀 뚜껑;vending machine 자판기;
rainbow 무지개;lightning 번개;icicle 고드름;iceberg 빙산;volcano 화산;glacier 빙하;sand dune 모래 언덕;cliff 절벽;
valley 계곡;creek 개울;stream 개울;swamp 늪;tidal flat 갯벌;rice paddy 논;terraced field 계단식 논;coral reef 산호초
`;

const KOREAN = new Map(
  WORDS.split(";").map((entry): [string, string] => {
    const [, english, korean] = /^([\x20-\x7e]+?) ([가-힣].*)$/.exec(entry.trim())!;
    return [english, korean];
  }),
);

/** Where these words show the other meaning, no name is given: an Apple laptop is not a 사과. */
const OTHER_SENSE: [RegExp, RegExp][] = [
  [/^apples?$/, /\b(laptop|computer|iphone|ipad|macbook|imac|watch|store|device|keyboard)s?\b/],
  [/^seals?$/, /\b(wax|official|government|state|royal|university|rubber|presidential|national)\b/],
  [/^turkey$/, /\bflag\b/],
];

/** "salmon pink" and "lime green" are colors. */
const COLORS = /^(red|pink|green|blue|yellow|brown|colou?red|colou?r)$/;

const ENDS: [RegExp, string][] = [
  [/ies$/, "y"],
  [/ves$/, "f"],
  [/geese$/, "goose"],
  [/es$/, ""],
  [/s$/, ""],
];

function find(words: string[]): string | undefined {
  const name = words.join(" ");
  const singular = ENDS.filter(([end]) => end.test(name)).map(([end, by]) => KOREAN.get(name.replace(end, by)));
  return KOREAN.get(name) ?? singular.find(Boolean);
}

/** Most words in one name here: "lily of the valley". */
const LONGEST = 4;

/**
 * The Korean names of the things in a list like "great white shark, ocean". Of each, the longest
 * name that is known counts: a polar bear is not also a bear.
 */
export function koreanNames(list: string): [string, string][] {
  const found = new Map<string, string>();
  for (const item of list.toLowerCase().split(/[,.;\n]/)) {
    const words = item.match(/[a-z]+(?:-[a-z]+)*/g) ?? [];
    for (let at = 0; at < words.length; at++) {
      for (let n = Math.min(LONGEST, words.length - at); n > 0; n--) {
        const name = words.slice(at, at + n);
        const korean = find(name);
        if (!korean) continue;
        const english = name.join(" ");
        const other =
          /\b(logo|brand)\b/.test(item) ||
          COLORS.test(words[at + n] ?? "") ||
          OTHER_SENSE.some(([word, sign]) => word.test(english) && sign.test(item));
        if (!other) found.set(english, korean);
        at += n - 1;
        break;
      }
    }
  }
  return [...found];
}

/** Other models, and Qwen3.5 on Snapdragon, were not tried with this. */
export function namesThingsFirst(target: TargetMode, model: string, question: string): boolean {
  return target === "x64" && isOneForAll(model) && /[가-힣]/.test(question);
}

/**
 * The question comes last. With the names after it, the replies said little but those names, and a
 * poem got stuck on one line. Less chance (temperature 0.2) was no better: long replies repeated themselves.
 */
export const withNames = (question: string, names: [string, string][]) =>
  `(사진 속 이름: ${names.map(([english, korean]) => `${english} ${korean}`).join(", ")})\n\n${question}`;
