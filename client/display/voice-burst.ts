import * as THREE from 'three';
import type { Voice } from '../../shared/protocol.ts';
import type { Singing } from './sound.ts';
import { toneOf, toneTex } from './tones.ts';
import { FLOOR_Y, STAND, clamp01, f, mix, smooth } from './world.ts';
import { AIM, BANDS, CLIMB, FACE, FACE_LIFT, FACE_TO, FAR_BIG, NEAR_BIG, OUTLINE_GLSL, TURN, bandsOfWave, lumpOf, nextTurn, paceAt } from '../../shared/voice-shape.ts';

// 声の波。声が画面の外から流れ込み、伸びていく粒の立体を「生み出す」(もとからある形を動かすのではない)
//  - 奥行き     : 画面の端の手前から入り、横からの姿を見せて横切り、だんだん奥へ曲がって、反対側の地平線の上の空へ流れる。大きな声ほど、遠くまで届く
//  - 静かなとき : 何もない
//  - 話し始め   : 画面の左か右の外から、ふわっと入ってきて、向こう側まで伸びる
//  - 話している間: 同じ 1 つの波が流れ続ける。新しい声は入口から入り、前の声は形を保ったまま先へ流れていく
//                 → 声の移り変わりが、波の長さ方向にそのまま残る
//  - いまの声の強さ: 入口から向こう側まで、ふるえのように一気に走り抜ける。声の一つ一つに、波全体がすぐ応える
//                    声の大きさ = 竜巻を回す力。大きな声は、プロペラのように羽根を立てて速く回り、前へ進み、粒を振り飛ばす。弱まると惰性で落ちる
//  - つながり   : はじまりと終わりは、すぐ分かるように速く。その間の変化は、1 本の動きとしてなめらかに(全部、同じばねで動く)
//                    高い声では特に激しい。小さいと細く静かな糸、大きいと巻きがほどけるように開き、粒が渦の腕を引いて飛ぶ
//                    同じ山がくり返さないように、太さ・羽根・巻きをふぞろいにし、中に速く回る細い芯を通す
//  - 急に大きく : 衝撃が、入口から向こう側まで波を走り抜ける
//  - いまの声の高さ: 竜巻の形。低いと、下で太く、ゆるく巻く。高いと、上で細く、細かく巻く(回る速さは、高さでは変わらない)
//  - 短い間     : 消えかけた同じ波が、続きを話すとまた戻る(新しい波にはならない)
//  - 声のあと   : 止まった瞬間から暗くなり始め、回転は止まり、ふくらんだ形のまま、進んでいた向きへ減速しながら滑り、粒がほどけて、ふわっと消える
//  - 人ごと     : 高さ・傾き・ねじれ・表面の模様は、その人に決まったもの(同じ人の同じ言葉は、同じ姿になる)。話すたびに変わるのは、入ってくる側だけ
//  - 人が増える : それぞれの波が画面いっぱいに重なり、濃く、複雑になる(大きさの上限も粒の数も、全員同じ)
// しくみ: 波ごとに「声の記録」(時間の目盛り × 特徴)を 1 枚の表に持つ。粒は入口で生まれ、生まれた瞬間の声を記録から読んで、流れていく
// 色: 舞う粒は、その人の色。波そのものは白〜グレーに、その人の色の粒が混ざる

const BODY = 750; // かたまり 1 つの、波の立体になる粒の数
const DUST = 330; // かたまり 1 つの、波から離れて舞う粒の数(波の粒とは別なので、波の姿は薄くならない)
const CHUNK = BODY + DUST; // 粒のかたまり 1 つの数
const CHUNKS = 600; // かたまりの数(全員で分け合う)
const COUNT = CHUNK * CHUNKS;
const STREAMS = 96; // 同時に出せる波の数(消えかけのものも入れて)

// 時間
const FADE_IN = 0.025; // ふわっと現れるまでの秒数
const FADE_OUT = 0.85; // 声が止まってから、消えきるまでの秒数
const FADE_CURVE = 1.25; // 消え方。大きいほど、止まった瞬間にすぐ暗くなり、最後はゆっくり消える(1 = まっすぐ)
const FADE_BACK = 0.15; // 短い間(ま)のあと、同じ波が戻ってくるまでの秒数。話の切れ目で、ちらつかないように
const JOIN = 0.5; // この秒数までの間(ま)なら、同じ波の続きになる
const TRAVEL = 1.2; // 入口から向こう側まで流れる時間(伸びるときの速さで)
const EASE = 1.1; // 小さいほど、はじめに速く伸びて、先でゆっくりになる
const RUSH = 5; // 入ってくるときの速さ(ふだんの何倍か)。大きいほど、声を出した瞬間に応える
const FLOW = [0.4, 1.2] as const; // 伸びきったあと、話し続けている間の流れの速さ(伸びるとき = 1)[小さな声, 大きな声]。大きな声ほど、前へ押し進める
const SETTLE = 0.1; // 声が止まってから、回転が止まり、入口が閉じるまでの速さ(秒)
// 声が止まったあとの進み方。マニュアル車のエンジンブレーキのように、離した瞬間からぐっと減速し、止まりきらずに進む
const BRAKE = 0.16; // 減速にかかる時間(秒)。小さいほど強くブレーキがかかる
const GLIDE = 0.05; // 減速したあとに残る速さ(単位は FLOW と同じ)
const HEAD_START = 0.18; // 始まったとき、もう入ってきている分(流れの時間)。波の先頭は薄くて見えないので、その分の待ちをなくす
const MIN_LENGTH = 0.7; // 短い一言でも、これだけの長さの波になる

// 大きくなるときは、すぐ応える(声と画面の間に、待ちを感じさせない)。小さくなるときと、高さの変化は、なめらかに
// 話している間の変化は、全部、行きすぎない同じばねで追いかける(すぐ動き始めて、やわらかく着く)。数字が大きいほど速い。約 4 ÷ 数字 = 9 割まで届く秒数
const EASE_PITCH = 20; // 声の高さ → 波の高さと太さ
const EASE_LOUD = [20, 70] as const; // 声の大きさ → 太さ [弱まるとき, 強まるとき]
const EASE_LIGHT = [32, 80] as const; // 声の大きさ → 明るさ
const EASE_SPIN = [8, 40] as const; // 声の大きさ → 回る力。弱まるときは、惰性が残る
const EASE_WIND = 4.2; // 巻きのきつさ。高さよりゆっくり追いかけて、巻き上がり、ほどける(速いと、波全体がむちのように振り回される)
const EASE_START = 90; // 話し始めは速い。はじめから、その声の大きさと高さで入ってくる
const START_TIME = 0.3; // この秒数をかけて、上の速さから、ふだんの速さへ移る
// 声の終わり。出し終わりには、音がだんだん小さくなるが、話した人は「小さくした」とは思っていない。だから縮ませずに、大きいまま弾けさせる
const KEEP = 0.12; // 小さくなり始めてから、この秒数は、太さだけは、そのままで待つ(出し終わりなのか、小さい声で続くのかが、ここで分かる)。長いと、話の強弱に遅れて見える
const KEEP_LIGHT = 0.3; // 待っている間も、明るさと回る力は、すぐ応える。そのとき、前の強さを残す割合
const BEAT_HIT = 0.4; // 1 音ごとに、波全体を走り抜ける衝撃の強さ(いちばん大きな声のとき)。話すリズムが、そのまま見える
const LAST_LOUD = 0.7; // 声が止まったとき、この秒数の間でいちばん大きかった声の大きさで終わる
const LAST_EASE = 32; // その大きさへ戻る速さ(大きいほど速い)
const LAST_BURST = [0.25, 1] as const; // 弾ける強さ [小さな声, 大きな声]
const LAST_FLASH = 0.7; // 弾ける瞬間に、明るくなる割合
const LAST_FAR = 5.2; // いちばん遠くまで弾ける粒が、飛ぶ距離
const CARRY = 0.07; // 変化の途中で声が止まったとき、その動きが続く長さ(秒)

// いまの声の強さが、波全体を走り抜けるふるえ
const PULSE = 1; // 強さ。0 = なし
const PULSE_TRAVEL = 0.06; // 入口から向こう側まで走る秒数
const PULSE_SIZE = [0.42, 1.3] as const; // 低い声の太さ [小さな声, 大きな声]。大きさの違いが、いちばん先に目に入るように
const PULSE_LIGHT = [0.35, 1.35] as const; // 明るさ
const PULSE_WAVE = [0.6, 1.3] as const; // 波の大きさ
// 声の大きさ = 竜巻を回す力
const WHIRL = [0.4, 11] as const; // 回る速さ(ラジアン/秒)[小さな声, 大きな声]
const COIL_BLADE = 0.12; // 小さくても高い声なら、巻きが見えるように出しておく羽根の強さ(大きな声 = 1)
const FLING = 1.5; // 大きな声のとき、羽根の先から、回る向きへ振り飛ばされる粒の広がり
// 高い声 × 大きな声。細い形では大きさの変化が見えにくいので、思いきり暴れさせる
const WILD_SIZE = [0.5, 1.8] as const; // 高い声の太さ [小さな声, 大きな声](低い声は PULSE_SIZE)
const WILD_LIGHT = [0.45, 2.3] as const; // 高い声の明るさ [小さな声, 大きな声](低い声は PULSE_LIGHT)。白くつぶれないように、開いて太くなってから明るくする
const WILD_THIN = 0.35; // そのとき、まだ細い入口での明るさの割合(ふだんは THIN_LIGHT)
const WILD_SPIN = 20; // 高くて大きな声の、回る速さ(ラジアン/秒)
const WILD_RIDGE = 0.42; // 羽根の盛り上がり(ふだんは RIDGE)
const WILD_FLING = 3; // 粒が飛ぶ距離(ふだんは FLING)
const WILD_LAG = 0.55; // 飛んだ粒が、回転に遅れて渦の腕を引く量(距離 1 あたりのラジアン)
const WILD_DROP = 0.8; // 開いた分、画面の上で切れないように下げる量
// 同じ山のくり返しに見えないように、ふぞろいにする(どれも、高くて大きい声のときだけ)
const CARVE = 0.5; // 生まれたときの声の大きさが、その場所の太さに残る割合。叫んだ所はふくらみ、弱めた所はくびれる
const BLOOM = 0.5; // 伸ばした声でも現れる、大きなふくらみと、くびれの強さ
const ARMS = 0.45; // 3 枚の羽根の、大きさの差
const UNEVEN = 0.95; // 巻きの、きつい所とゆるい所の差(ラジアン)。1.3 を超えると、巻きが逆になる所ができて、ぼやける
const CORE_SHARE = 0.2; // 中を通る細い芯になる粒の割合
const CORE = [0.24, 1.5, 0.6] as const; // 芯の太さ(外側に対する割合), 巻きの細かさ(倍), 外側より速く回る分(割合)
const CORE_LIGHT = 1; // 芯の明るさ
const CORE_AT = 0.35; // 激しさがここを超えると、芯に分かれる(分かれる瞬間は、消えて見えない)
const EDGE = [0.35, 0.5] as const; // 大きな声で、羽根の先が重なる所を、白くつぶれないように暗くする割合 [低い声, 高い声]
// 急に声が大きくなったときの衝撃
const HIT = [0.25, 0.8] as const; // ふくらむ割合 [低い声, 高い声]
const HIT_TRAVEL = 0.16; // 入口から向こう側まで走る秒数
const HIT_UP = 0.025; // 立ち上がる速さ(秒)
const HIT_DOWN = 0.12; // 消える速さ(秒)。大きいほど、長いこぶになる
// 縁の流れ: 舞う粒は全部、波の上下の輪郭に沿って、その人の色で濃く集まる(ライトセーバーの光のように)。
// 波が前へ進む間、粒は縁をこするように、入口の側へ絶え間なく流れ続ける。きっかけで飛び出すものはない
const RIM_FLOW = [0.22, 1] as const; // 逆向きに流れる速さ(1 = 1 秒で、波の端から端まで)[小さな声, 大きな声]
const RIM_VARY = [0.45, 1.8] as const; // 粒ごとの速さの違い
const RIM_DEEP = [0.09, 0.3] as const; // 縁にたまる層の厚さ [小さな声, 大きな声]
const RIM_AWAY = 0.5; // 縁を離れて、外へなびく粒の割合
const RIM_FAR = [1.5, 6.5] as const; // その粒が離れる、いちばん遠い距離 [小さな声, 大きな声]
const RIM_PUFF = 0.8; // 流れの濃い所と薄い所の差。これが縁に沿って動くので、流れて見える(0 = どこも同じ)
const RIM_LIGHT = [0.7, 1.45] as const; // 明るさ [小さな声, 大きな声]
const RIM_SWAY = [1.1, 0.85] as const; // 離れた粒が、渦でばらばらに散る幅 [横, 縦]
const DUST_SIZE = [0.007, 0.0115] as const; // 粒の大きさ(波の粒は 0.0095〜0.0135)
// 声の大きさは、耳の感じ方に近い dB で扱う(0 = 最大)
const LOUD_RANGE = [-36, -16] as const; // この範囲を、小さな声 → 大きな声とする。小さい側は、声が始まる大きさ(voice-analysis.js の OPEN_DB)に合わせる
const OWN_LOUD = 0.4; // 「その人のいつもの大きさ」からの差を、どれだけ混ぜるか。小さな声の人も、大きな声の人も、同じように動く
const OWN_LOUD_RANGE = 8; // いつもの大きさから、これだけ離れたら最大 (dB)
const LOUD_CONTRAST = 1.2; // 大きい・小さいの差を、どれだけ強めるか
const STALE = 0.3; // この秒数、声が届かなければ止まったとみなす

// 奥行きの道のり(NEAR_BIG, FAR_BIG, AIM, CLIMB)は、スマホと同じもの(shared/voice-shape.ts)
const EASE_REACH = 5; // 届く遠さが、声の大きさを追いかける速さ(速いと、波の先が前後にがたつく)
const SLANT = 0.12; // 波の厚みが、進む向きの斜めに合わせて、横へずれる割合
const FACE_SLANT = 0.08; // 手前側で、筒の口がこちらを向く度合い(大きいと、前と後ろの筋が混ざって、横からの形がぼやける)
const FACE_HIDE = 0.6; // 手前側で、裏側をさらに暗くする度合い(手前の面の筋が、はっきり見えるように)
const FACE_BODY = 3.4; // 太くするのは、波の中心からこのくらいまで
const FACE_GRAIN = 0.35; // 太く見える所の粒を、そのぶん細かくする度合い
const FACE_EVEN = 1.7; // 広がった面で、粒がまばらに暗くならないように足す明るさ
const FACE_CROWD = 0.25; // 大勢のとき、手前の太さを増す割合(1 人のときに対して。全員同じ)
const THICK = 0.06; // 波の厚みの手前側と奥側の、大きさの差
const FRAY = 1.1; // 溶けるとき、粒がまわりへほどける広さ。小さいと、先が槍のようにとがる
const EVEN_FAR = 0.65; // 遠くで集まった粒を、どれだけ暗くするか(大きいほど暗い)
const MELT = 0.54; // 道のりのここから先で、粒が少しずつ減って、空へ溶ける(1 = 最後まで溶けない)
const MELT_SOFT = 0.22; // 粒 1 つが、薄れて消えるまでの道のり
const MELT_PATCH = 0.16; // 消える場所の、むら。大きいほど、溶けぎわが雲のようにふぞろいになり、切り口に見えない
const DRIFT = [0.15, 1.5] as const; // 溶ける粒が、波を離れて流される距離 [進む向き(画面の幅に対する割合), 上下のばらけ]
const GRAIN_FAR = 0.45; // 粒の大きさが、遠さでどれだけ変わるか(1 = 本物の遠近のまま)

// 声の高さで、波の姿が変わる。[低い声, 高い声]
const CENTER_Y = [-1.4, 2.1] as const; // 高さ
const RADIUS = [2.5, 1.05] as const; // 太さ(低い = 大きな竜巻, 高い = きゅっと締まった竜巻)。声の強さでも少し変わる
const LIVE = 0.5; // 高さと太さのうち、いまの声で波全体がすぐ動く割合。残りは、生まれたときの声のまま流れる(旋律の跡)
const BEND = [0.8, 0.2] as const; // 波全体の、ゆったりしたうねりの大きさ(高い声では、ほぼ落ち着く)
const BEND_RATE = 0.8; // うねりの数(流れの時間 1 あたり)
const WRAPS = 3.4; // 高い声のとき、らせんが端から端までに巻く回数(低い声では、ほとんど巻かない)
const STRANDS = 3; // らせんの帯(プロペラの羽根)の数(整数)
const GATHER = 0.7; // 羽根が立ったとき、粒をどれだけ帯へ寄せるか(0 = 均一。1 に近いほど、はっきりした線になってしまう)
const RIDGE = 0.27; // 帯の盛り上がり(太さに対する割合)
const WOBBLE = 0.13; // 高い声のとき、軸のゆれ。大きくすると、ヘビのように見えてしまう
const PITCH_TRAVEL = 0.1; // 高さの変化が、入口から向こう側まで伝わる秒数
const OLD_WAVE = 0.45; // 生まれたときの声の波(旋律の跡)を、どれだけ残すか
const CONTRAST = 1.9; // 高い・低いの差を、どれだけ強めるか
const Y_SPREAD = [0.25, 1.8] as const; // 波ごとの、でたらめな高さのずれ [1 人, 大勢]。1 人のときは、声の高さが分かるよう小さく
const HIDE = 0.75; // 手前の面が、裏側をどれだけ隠すか(大きいほど立体に見える)
const WAVE = [0.9, 0.6] as const; // 波の大きさ
const CYCLES = [1.4, 3.2] as const; // 端から端までに入る波の数。声の形が、くり返して読めるように
const RISE = [-0.3, 0.3] as const; // 流れながら、上下へ動いていく量(低い = 沈む, 高い = 上へ)
const LOOSEN = 0.75; // 消えるとき、どれだけほどけるか
const TOP = 4.6; // この高さまでに、溶けて消える(画面の上の端)

// 話し声の高さは、送られてくる範囲(70〜1000Hz)の一部しか使わない。その範囲(約 100〜370Hz)を、見た目の端から端まで広げる
const SPEECH = [0.13, 0.62] as const;
const OWN = 0.3; // 「その人のいつもの高さ」からの上がり下がりを、どれだけ混ぜるか。大きいほど、だれの声も似た姿になる(小さいほど、その人の声の高さが、その人の姿になる)
const OWN_RANGE = 0.1; // いつもの高さから、これだけ離れたら最大(約 5 半音)
const OWN_TIME = [3, 12] as const; // いつもの高さと大きさを覚える時間(秒)[はじめ, 慣れたあと]
const JUMP = 0.2; // 一度にこれ以上(約 9 半音)とんだら、聞きまちがいかもしれないので、少しあとの声でも同じなら信じる
const JUMP_WAIT = 0.03; // その「少しあと」の秒数。すぐあとの、ほとんど同じ音で確かめても意味がないため
// その人の口の形と声質(手元の線と同じ計算。shared/voice-shape.ts)が、波の輪郭になる。「あ」は大きく開いた山、「い」は細かく鋭い歯、「う」は丸く静か
const VOICE_SHAPE = 0.62; // 輪郭が、声の形でふくらみ、くびれる割合。0 = 声の形が出ない。0.8 を超えると、くびれが細くなりすぎる
const VOICE_TWIST = 0.36; // 下の縁は、どれだけ前の振動か(周期に対する割合。pad.ts の TWIST と合わせる)。上下がずれて、リボンのようにねじれる
const VOICE_OPEN = 0.22; // 口の開きで変わる、波の太さ(±)。太さを決めるのは、まず声の大きさ
const CERTAIN = 0.6; // 音程がこれよりはっきりしないときは、口の形を読まない
// 1 音ごとの姿(手元の線と同じ測り方。client/input/ear.ts)。生まれた瞬間の音を、粒が持ったまま流れるので、話した言葉が、波の上に並ぶ
const MIST = 1.5; // 息の音(さ・は): 面がほどけて、霧になって広がる距離
const CRACK = [0.62, 3.4] as const; // 弾ける音(か・た・ぱ): [割れ目の深さ, 粒が飛ぶ距離]
const GLASS = 0.24; // 閉じた響き(ま・ん): 粒が詰まった、なめらかな面。その分、細くなる割合
const TIMBRE = 0.3; // 声質が、表面の筋になる深さ
const SOUND_MORPH = 0.018; // 音の変わり目に追いつく速さ(秒)
const VOICE_MORPH = 0.03; // 形が、いまの声に追いつく速さ(秒)
const VOICE_TOP = 4.0; // 声の形の山が届く、いちばん上の高さ
const VOICE_PLAIN = 0.4; // だれの声でも同じに出る、ひだと盛り上がりを、どれだけ残すか(声の形を隠さないように)

const ALONE = 0.55; // 1 人が使える粒の割合。人が増えると全部に近づく
const CROWD = 0.3; // 人数でどれだけ早く濃くなるか
const SLIM = 0.3; // 大勢のとき、1 つの波をどこまで細くするか(霧にならず、重なりが見えるように)
const FAN = 3.8; // 大勢のとき、波の傾きを何倍まで散らすか(高さは Y_SPREAD。真ん中の帯に固まらず、画面いっぱいに重なるように)
const HANDOVER = 0.15; // 粒のかたまりが、別の波へ移るときに消える秒数(現れるのも同じ)
const THIN_LIGHT = 0.6; // 高い声の細い形の、入口での明るさの割合
const GAIN = 2.0; // 粒の明るさ
const TONE_MIX = [0.12, 0.9] as const; // 波そのものの色の濃さ [真ん中, 縁]。中は白く、縁ほどその人の色
const TONE_GAIN = 1.5; // その人の色の粒の明るさ(白い粒と、同じ強さに見えるように)

// 声の記録の表: 1 行 = 1 つの波。[目盛り × 6 マス] + 波そのものの情報 4 マス
const STEP = 0.02; // 1 目盛りの長さ(流れの時間)
const STEPS = 70; // 覚えておく目盛りの数。STEP × STEPS は TRAVEL より長くする
const CELLS = 5; // 高さ・強さ・鋭さ・はっきりさ / 波の位相 / どの高さの音が強いか(2 マス) / 息・弾ける音・閉じた響き・かたまりの太さ
const PULSES = 16; // ふるえの表の細かさ
const TEX_W = STEPS * CELLS + 4 + (PULSES / 4) * 4 + 1; // ふるえは、大きさ・明るさ・声の高さ・衝撃の 4 本。最後は、縁の流れの量

type Range = readonly [low: number, high: number];
const byPitch = ([low, high]: Range, p = 'pitch') => `mix(${f(low)}, ${f(high)}, ${p})`;

const byPulse = ([low, high]: Range, p = 'swell') => `mix(${f(mix(1, low, PULSE))}, ${f(mix(1, high, PULSE))}, ${p})`;

const VERT = /* glsl */ `
  attribute vec4 aSeed;
  uniform sampler2D uTable, uChunks, uTones;
  uniform float uW, uPx, uWarm, uFlip;
  varying float vA;
  varying vec3 vTone;
  int row;
  float clock, phase, tilt, curl, twist, slim, spin, lean, around, swell, turned, whirl, live, tone, aim, edge, wild, hit, rad, born, puff, arm, core;
  vec2 axis;
  vec4 b0, b1, sound; // 流れの時間 b に入ってきた音。solid の前に、listen で読む

  vec3 unit(vec3 v) { return v / max(length(v), 1e-4); } // 長さ 0 でも壊れない
  vec4 info(int i) { return texelFetch(uTable, ivec2(${STEPS * CELLS} + i, row), 0); }
  ${STAND}
  float big; // いま置いた粒の、遠さによる大きさ
  float wider = 1.0; // 手前側で、こちらを向いて太く見える倍率
  vec2 wayAt(float k) { // [大きさ, 画面の上で進んだ割合]
    float far = info(${4 + PULSES}).z, t = max(k, 0.0), less = (${f(NEAR_BIG)} - far) * pow(t, ${f(TURN)});
    return vec2(max(${f(NEAR_BIG)} - less, 0.1), (k * (${f(NEAR_BIG)} - less * ${f(1 / (TURN + 1))})) / (${f(NEAR_BIG)} - (${f(NEAR_BIG)} - far) * ${f(1 / (TURN + 1))}));
  }
  float facingAt(float gone) { return (1.0 - smoothstep(${f(FACE_TO[0])}, ${f(FACE_TO[1])}, gone)) * info(${4 + PULSES}).w; }
  // 波の中の場所(道のりの向き x, 高さ y, 波の中での手前 z)→ 画面の場所
  vec2 seen(vec3 p) {
    float k = clamp((p.x / uW + 0.52) / 1.05, -0.1, 1.1);
    // 横切りながら、だんだん奥へ曲がる。画面で進む長さは、その場所の大きさに比例する(wayAt)
    vec2 way = wayAt(k);
    float here = way.x, gone = way.y, facing = facingAt(gone), mid = ${byPitch(CENTER_Y, 'tone')};
    float out_ = length(vec2(p.y - mid, p.z)) * ${f(1 / FACE_BODY)}; // 波から離れて散った粒は、広げない(画面じゅうに散らばらないように)
    wider = 1.0 + ${byPitch(FACE, 'tone')} * facing / (1.0 + out_ * out_ * out_ * out_);
    float x = mix(-0.52, mix(${f(AIM[0])}, ${f(AIM[1])}, fract(phase * 5.7)), gone) * uW;
    big = here * (1.0 + ${f(THICK)} * clamp(p.z, -4.0, 4.0));
    float high = mid + (p.y - mid) * wider + (${byPitch(FACE_LIFT, 'tone')} * facing + ${byPitch(CLIMB, 'tone')} * gone) / big;
    return standAt(vec2(x / big + p.z * wider * mix(${f(SLANT)}, ${f(FACE_SLANT)}, facing), high), 1.0 / big, uFlip);
  }
  float grainAt() { return pow(big, ${f(GRAIN_FAR)}) * pow(wider, ${f(-FACE_GRAIN)}); } // 遠さによる、粒の大きさ
  // 遠くでは粒が集まるので、その分だけ暗くして、面の明るさをそろえる(白いかたまりにしない)
  float evenAt() { return pow(min(big * ${f(1 / NEAR_BIG)}, 1.0), ${f(EVEN_FAR)}) * pow(wider, ${f(FACE_EVEN)}); }
  float meltAt(float s) { return smoothstep(${f(MELT)}, 1.05, s); } // 溶け具合
  vec3 fray(float s, vec3 rnd) { float k = meltAt(s); return rnd * length(rnd) * k * ${f(FRAY)}; }
  // 向こう側で溶ける: 粒ごとに消える所が違い、その境目も、場所によって前後する
  float melt(float s, float dice, vec2 at) {
    float patch_ = sin(at.y * 1.7 + at.x * 0.6 + phase * 3.0 + turned * 0.5) + 0.6 * sin(at.y * 3.9 - at.x * 1.3 + phase * 7.0 - turned * 0.8);
    float last = mix(${f(MELT)}, 1.0, dice) + ${f(MELT_PATCH)} * 0.6 * patch_ * (1.0 - dice);
    return (1.0 - smoothstep(last - ${f(MELT_SOFT)}, last, s)) * (1.0 - 0.35 * meltAt(s));
  }
  // 溶ける粒は、波が止まる所を越えて、進んでいた向きへ、1 粒ずつ違う距離だけ流れていく(同じ所で止まると、そこが切り口になる)
  vec2 drift(float s, float far, float off) { float k = meltAt(s); return vec2(${f(DRIFT[0])} * uW * far * far, ${f(DRIFT[1])} * (off - 0.42) * far) * k * sqrt(k); }
  // 画面の上の端で切れて見えないように、溶かす
  float underTop(float y) { return 1.0 - smoothstep(${f(TOP - 0.3)} - min(big, 1.0), ${f(TOP)}, y); }
  // 流れの時間 b に入ってきた声。目盛りの間はなめらかにつなぐ
  vec4 heard(float b, int cell) {
    float k = max(b, 0.0) / ${f(STEP)}, i = floor(k);
    int n = int(i);
    return mix(texelFetch(uTable, ivec2((n % ${STEPS}) * ${CELLS} + cell, row), 0),
               texelFetch(uTable, ivec2(((n + 1) % ${STEPS}) * ${CELLS} + cell, row), 0), k - i);
  }
  void listen(float b) { b0 = heard(b, 2); b1 = heard(b, 3); sound = heard(b, 4); }
  ${OUTLINE_GLSL}
  // 道のり s の所に、いま届いている声の強さ
  float pulseAt(float s, int cell) {
    float w = clamp(s, 0.0, 1.0) * ${f(PULSES - 1)}, i = min(floor(w), ${f(PULSES - 2)});
    int p = int(i), q = p + 1;
    return mix(info(cell + p / 4)[p % 4], info(cell + q / 4)[q % 4], w - i);
  }
  // 入口からの道のり 0..1。はじめ速く、先でゆっくり
  float along(float a) { return (1.0 - exp(-a / ${f(EASE)})) / ${f(1 - Math.exp(-TRAVEL / EASE))}; }
  float ageAt(float s) { return -${f(EASE)} * log(1.0 - s * ${f(1 - Math.exp(-TRAVEL / EASE))}); } // along の逆: 道のり s の所へ着く時間
  // 波の表面(中は空洞)。a = 入ってきてからの時間, v = まわり 0..1
  // a は慣性で滑った分をのぞいた時間(滑っている間、形は変わらない), b = 生まれた時刻
  vec3 solid(float a, float b, float v, vec4 h, float ph0) {
    float s = along(a), pitch = h.x, coil = live * live;
    // 大きな声ほど、粒がらせんの帯に集まり、羽根になる
    float blade = 1.0 - (1.0 - ${f(COIL_BLADE)} * coil) * (1.0 - swell);
    float ang = v * 6.28318 - ${f(GATHER / STRANDS)} * blade * sin(v * ${f(STRANDS * 2 * Math.PI)});
    float lead = 1.0 - clamp(b / 0.4, 0.0, 1.0), tip = sqrt(max(1.0 - lead * lead, 0.0)); // 先頭は、とがらず丸い
    float body = tip * h.y * mix(${byPulse(PULSE_SIZE)}, ${byPulse(WILD_SIZE)}, coil) * (1.0 + ${byPitch(HIT, 'coil')} * hit) * (0.62 + 0.38 * sin(3.14159 * pow(clamp(s, 0.0, 1.0), lean))) * mix(0.75, 1.0, smoothstep(0.0, 0.35, a));
    float ph = ph0 + phase + v * around;
    float w = hillAt(b0, ph) * ${byPitch(WAVE)} * (0.1 + 0.9 * body) * ${byPulse(PULSE_WAVE)};
    w *= ${f(OLD_WAVE)} * (1.0 - 0.65 * clamp(pitch - live, 0.0, 1.0)); // 声が下がったら、前の細かい波はすぐ静まる
    // ひだは、流れる粒と一緒に動く(b で決まるため)
    float fold = ${f(VOICE_PLAIN)} * (0.2 * sin(ang * 3.0 + b * 5.0 + phase * 5.0) + 0.13 * sin(ang * 5.0 - b * 8.0 + phase * 9.0) + 0.12 * sin(ang * 2.0 + b * 11.0 - phase * 7.0));
    // 声質: 強い音域ほど、その細かさの筋が立つ。人ごとに違う
    fold += ${f(TIMBRE)} * ((b0.y - 0.6) * cos(ang * 7.0 + b * 4.0) + (b1.x - 0.5) * cos(ang * 11.0 - b * 7.0) + 0.7 * (b1.z - 0.5) * cos(ang * 17.0 + b * 10.0));
    fold *= 1.0 - sound.z;
    float r = slim * ${byPitch(RADIUS, 'tone')} * body * mix(${f(1 - VOICE_OPEN)}, ${f(1 + VOICE_OPEN)}, openOf(b0)) * (1.0 + fold) + w * mix(0.55, 1.0, slim);
    // 竜巻: 大きな声ほど羽根が盛り上がり、高い声ほどきつく巻いて、先へ向かって少し開く
    edge = cos(ang * ${f(STRANDS)});
    arm = 1.0 + ${f(ARMS)} * wild * cos(ang - 0.3); // 大・中・小の羽根
    // ふくらみと、くびれ。粒と一緒に流れながら、少しずつ変わる
    float swells = sin(b * 5.3 + phase * 11.0 + turned * 0.9) + 0.6 * sin(b * 9.1 - phase * 5.0 - turned * 1.4);
    puff = mix(1.0, clamp((1.12 + ${f(BLOOM * 0.5)} * swells) * mix(1.0, 0.5 + 0.6 * born, ${f(CARVE)}), 0.4, 2.0), wild);
    r *= sound.w * (1.0 - ${f(CRACK[0])} * sound.y) * (1.0 - ${f(GLASS)} * sound.z); // 1 音ごとのかたまり
    r *= puff * arm * mix(1.0, ${f(CORE[0])}, core);
    r *= mix(1.0, 0.7 + 0.55 * s, coil);
    // 向こう側(s = 1)を基準に巻く。声が上がって巻きが増えるとき、回っている向きへ巻き上がる
    float wind = (1.0 + ${f(CORE[1] - 1)} * core) * (s - 1.0) * mix(twist * 2.4, sign(twist) * ${f(WRAPS * 2 * Math.PI)}, info(3).w);
    // 巻きのきつい所と、ゆるい所が、波の上をゆっくり動いていく
    wind += wild * sign(twist) * ${f(UNEVEN)} * (sin(6.28318 * (s * 1.3 - turned * 0.3) + phase * 3.0) + 0.45 * sin(6.28318 * (s * 2.6 + turned * 0.2) - phase * 8.0));
    float turn = ang + wind + spin;
    aim = turn;
    // 声の形: 上の縁はいまの振動、下の縁は少し前の振動。横(手前と奥)では 0 なので、立体のまま、輪郭だけがその人の声になる
    float up = cos(turn);
    r *= 1.0 + mix(${f(RIDGE)}, ${f(WILD_RIDGE)}, wild) * blade * edge * (1.0 - ${f(1 - VOICE_PLAIN)} * up * up); // 羽根は、輪郭では控えめに
    float said = up * outlineAt(b0, b1, ph0 - ${f(VOICE_TWIST)} * (0.5 - 0.5 * up), (1.0 - sound.z) * (1.0 - 0.7 * sound.x));
    r *= 1.0 + ${f(VOICE_SHAPE)} * said * (up < 0.0 && said > 0.0 ? 0.6 : 1.0); // 下は、水面に切られるので控えめに
    // 画面の上の端で切れないように、山の高さをなめらかに抑える
    float room = max(1.2, ${f(VOICE_TOP)} - ${byPitch(CENTER_Y, 'tone')} - info(1).x + ${f(WILD_DROP)} * wild * puff);
    room *= 1.0 - 0.3 * facingAt(wayAt(clamp(s, 0.0, 1.0)).y); // 手前側は太く見えるので、その分だけ低く
    r /= pow(1.0 + pow(r * max(up, 0.0) / room, 6.0), ${f(1 / 6)});
    float bend = curl * sin(3.14159 * (s * 1.5 + phase) - turned * 0.3) + (s - 0.5) * tilt
      + tip * ${byPitch(BEND, 'live')} * sin((b * ${f(BEND_RATE)} + phase) * 6.28318);
    float wob = wind * 0.6 + whirl * 0.5;
    axis = vec2(bend, 0.0) + ${f(WOBBLE)} * coil * tip * vec2(cos(wob), sin(wob));
    rad = r;
    return vec3((s * 1.05 - 0.52) * uW, r * cos(turn) * 0.95 + axis.x, r * sin(turn) + axis.y);
  }
  vec3 stream(vec3 p) {
    vec3 a = sin(p.yzx * 0.9 + vec3(1.3, 4.1, 2.2) + phase);
    return a + 0.7 * sin(p.zxy * 2.1 + a * 1.4 + vec3(3.1, 0.4, 5.2));
  }

  // 弾ける瞬間の光。すっと上がって、すぐ引く
  float burstLight(float gone) { return 1.0 + info(${4 + PULSES}).y * ${f(LAST_FLASH)} * smoothstep(0.0, 0.06, gone) * exp(-gone * 5.0); }
  // 声の終わりに、輪郭から外へ弾ける距離。すぐ飛び出して、やわらかく止まる
  float burstOut(float gone, float r) { return info(${4 + PULSES}).y * ${f(LAST_FAR)} * (1.0 - exp(-gone * 4.5)) * (0.12 + 0.88 * r * r * r); }

  // 縁の流れの粒。流れた量で決まる場所 s(入口 0 〜 向こう側 1)の、いまの波の輪郭に沿う
  void rimFlow(float show, float side, float gone, float offY, float slidNow) {
    vec4 r1 = fract(aSeed.xyzw * vec4(311.0, 127.0, 71.0, 53.0)), r2 = fract(aSeed.wzyx * vec4(89.0, 211.0, 157.0, 41.0));
    float flow = info(${4 + PULSES}).x * mix(${f(RIM_VARY[0])}, ${f(RIM_VARY[1])}, r1.x);
    float s = fract(aSeed.x - flow); // 流れが進むほど、入口へ近づく
    float a = ageAt(s * 0.99), slid = max(slidNow - heard(max(clock - a, 0.0), 1).y, 0.0), b = clock - slid - a;
    if (b <= 0.0) return; // 波がまだ届いていない所
    vec4 h = heard(b, 0), g = heard(b, 1);
    if (h.y < 0.02) return;
    swell = pulseAt(s, 4); live = pulseAt(s, ${4 + PULSES / 2}); hit = pulseAt(s, ${4 + (PULSES / 4) * 3}); core = 0.0;
    tone = mix(h.x, live, ${f(LIVE)}); wild = live * live * swell; born = g.w;
    float up = r1.z < ${byPitch([0.68, 0.52], 'tone')} ? 1.0 : -1.0;
    // 輪郭 = 上(下)を向いた所のうち、いちばん外にある所
    listen(b);
    solid(a, b, 0.0, h, g.x);
    float base = aim, high = -9.0;
    for (int i = -1; i <= 1; i++) {
      vec3 q = solid(a, b, fract((float(i) * 0.55 + (up > 0.0 ? 0.0 : 3.14159) - base) / 6.28318), h, g.x);
      high = max(high, (q.y - axis.x) * up);
    }
    high *= 1.0 - 0.14 * wild;
    // 濃い所と薄い所。流れと一緒に、縁に沿って動く
    float along1 = (s + info(${4 + PULSES}).x) * 6.28318, puffs = 0.5 + 0.28 * sin(along1 * 2.0 + phase * 7.0 + up) + 0.22 * sin(along1 * 5.0 - phase * 4.0 + up * 2.0);
    float deep = ${byPitch(RIM_DEEP, 'swell')} * (0.6 + 0.8 * puffs) * (1.0 + 0.6 * hit) * mix(0.6, 1.0, slim);
    deep /= 1.0 + ${byPitch(FACE, 'tone')} * facingAt(wayAt(s).y); // 太く見える所でも、縁の線はくっきりしたまま
    deep *= (1.0 + 2.2 * sound.x) * (1.0 - 0.5 * sound.z);
    deep *= 1.0 + 0.9 * wild; // 激しい声では厚く、やわらかく(細いと、折れ線のように見える)
    // 縁にいちばん多く、外へ急に減る。内側へも少しにじませて、線に見えないようにする
    float d = -log(1.0 - 0.985 * r1.w) * deep * (fract(r1.w * 57.0) < 0.36 ? -0.9 : 1.0);
    float away = step(1.0 - ${f(RIM_AWAY)}, r1.y);
    d += away * ${byPitch(RIM_FAR, 'swell')} * pow(r2.x, 1.7) * mix(0.5, 1.0, slim) * (0.55 + 0.9 * fract(r2.x * 91.0));
    d += burstOut(gone, fract(r1.w * 83.0));
    d += ${f(CRACK[1])} * sound.y * pow(fract(r2.y * 73.0), 3.0) * (1.0 - exp(-a * 7.0));
    float x = (s * 1.05 - 0.52) * uW;
    vec3 to = vec3(x, axis.x + up * (high + d), 0.0);
    to.y += ${byPitch(RISE, 'tone')} * (a + gone);
    to += stream(to) * (a * a * 0.13 + gone * (0.25 + 0.55 * gone)); // 波そのものと同じほどけ方
    to.xy += stream(vec3(to.x * 0.8 + info(${4 + PULSES}).x * 6.0, to.y * 0.8, r2.y * 7.0 + clock * 0.8)).xy * vec2(${f(RIM_SWAY[0])}, ${f(RIM_SWAY[1])}) * (0.12 + min(d, 2.5) * 0.5) * away; // 離れた粒は、1 粒ずつ違う渦に乗って、ばらばらに散る
    float mean = ${f(1 / TRAVEL)}, mine = exp(-a / ${f(EASE)}) * ${f(1 / (EASE * (1 - Math.exp(-TRAVEL / EASE))))};
    to.x += (mean * slid + (mine - mean) * 0.08 * (1.0 - exp(-slid / 0.08))) * 1.05 * uW; // 声が止まったあと、波と一緒に滑る
    to.y += ${byPitch(CENTER_Y, 'tone')} + offY - ${f(WILD_DROP)} * wild * puff;
    vA = ${byPitch(RIM_LIGHT, 'swell')} * show * mix(1.0, 0.25 + 1.5 * puffs, ${f(RIM_PUFF)}) * mix(1.0, 0.9, away) * mix(0.5, 1.3, r2.z) * (1.0 + 0.3 * hit);
    vA *= mix(0.45, 1.0, smoothstep(0.0, 0.45, high)); // 細い所は、上下の縁と中が重なるので、白くつぶれないように
    vA *= (1.0 - 0.35 * wild) * burstLight(gone);
    to += fray(s, r2.zxw * 2.0 - 1.0);
    vec2 spot = seen(to) + drift(s, fract(r2.x * 47.0), fract(r2.y * 59.0));
    vA *= underTop(spot.y) * evenAt();
    vA *= smoothstep(0.0, 0.05, s) * melt(s, fract(aSeed.y * 43.0), spot) * smoothstep(0.0, 0.18, b) * smoothstep(0.02, 0.5, h.y);
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.6)}, to.y);
    float small = uPx * mix(${f(DUST_SIZE[0])}, ${f(DUST_SIZE[1])}, r2.w) * grainAt();
    gl_PointSize = max(1.0, small);
    vA = clamp(vA * min(1.0, small * small), 0.0, 3.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(spot.x * side, spot.y, 0.0, 1.0);
  }

  void main() {
    vA = 0.0; vTone = vec3(0.95);
    gl_PointSize = 1.0;
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // 使っていない粒は、画面の外
    if (uWarm > 0.5) return;
    vec4 own = texelFetch(uChunks, ivec2(gl_VertexID / ${CHUNK}, 0), 0); // このかたまりの、波の番号と濃さ
    if (own.x < 0.0 || own.y <= 0.0) return;
    row = int(own.x);
    vec4 A = info(0), B = info(1), C = info(2), D = info(3);
    clock = A.x;
    float level = A.y, gone = A.z, side = A.w;
    tilt = B.y; curl = B.z; twist = B.w;
    phase = C.x; slim = C.z;
    vec3 person = texelFetch(uTones, ivec2(int(C.w + 0.5), 0), 0).rgb * ${f(TONE_GAIN)};
    lean = 0.75 + 0.6 * fract(phase * 7.3); // 太い所が、手前寄りか先寄りか
    around = floor(fract(phase * 13.7) * 5.0) - 2.0; // 波がまわりへ巻く数。整数なので、つなぎ目が出ない
    turned = C.y;
    whirl = D.y;
    spin = phase * 2.0 + whirl;
    if (gl_VertexID % ${CHUNK} >= ${BODY}) {
      vTone = person;
      rimFlow(level * own.y, side, gone, B.x, D.x);
      return;
    }
    float a = mod(aSeed.x * ${f(TRAVEL)} + clock, ${f(TRAVEL)}), b = clock - a, v = aSeed.y;
    if (b < 0.0) return; // まだ生まれていない
    vec4 h = heard(b, 0);
    if (h.y < 0.02) return; // 声のない所
    listen(b);
    vec4 own4 = sound;
    float pitch = h.x, sharp = h.z, loose = max(max(max(1.0 - h.w, 0.0) * (0.75 - 0.5 * sound.z), gone * ${f(LOOSEN)}), 0.7 * (1.0 - smoothstep(0.0, 0.25, b))); // 先頭は、もやのようにやわらかい
    vec4 own2 = heard(b, 1); // 位相, 生まれたときまでに滑った量, 入口の開き, 生まれたときの声の大きさ
    float slid = max(D.x - own2.y, 0.0); // 生まれてから、慣性で滑った時間
    float open = own2.z;
    if (open < 0.02) return; // 声が止まったあとは、新しく生まれない
    a = max(a - slid, 0.0);
    // 滑り始めは自分の速さのまま、だんだん全体が同じ速さにそろう(形がつぶれない)
    float mean = ${f(1 / TRAVEL)}, mine = exp(-a / ${f(EASE)}) * ${f(1 / (EASE * (1 - Math.exp(-TRAVEL / EASE))))};
    float ahead = mean * slid + (mine - mean) * 0.08 * (1.0 - exp(-slid / 0.08));
    swell = pulseAt(along(a), 4);
    float glow = pulseAt(along(a), ${4 + PULSES / 4});
    live = pulseAt(along(a), ${4 + PULSES / 2});
    tone = mix(pitch, live, ${f(LIVE)});
    hit = pulseAt(along(a), ${4 + (PULSES / 4) * 3});
    wild = live * live * swell; // 高くて大きい声
    born = own2.w;
    float inner = step(${f(1 - CORE_SHARE)}, fract(aSeed.z * 211.0)); // 芯になる粒
    core = inner * step(${f(CORE_AT)}, wild);
    spin += core * D.z;
    float ph = own2.x, da = 0.012;
    vec3 q = solid(a, b, v, h, ph);
    vec3 away = vec3(0.0, sin(aim), -cos(aim)) * sign(twist); // 回っている向き
    float tipped = smoothstep(-0.2, 0.9, edge); // 羽根の先
    float turn0 = aim, rad0 = rad;
    vec2 axis0 = axis;
    vec3 beside = solid(a, b, v + 0.012, h, ph) - q;
    listen(b - da);
    vec3 n = unit(cross(beside, solid(a + da, b - da, v, heard(b - da, 0), heard(b - da, 1).x) - q) * 100.0);
    vec3 rnd = fract(aSeed.wzw * vec3(91.7, 173.9, 317.3)) * 2.0 - 1.0;

    float facing = facingAt(wayAt(along(a)).y), tight = 1.0 / (1.0 + 1.6 * ${byPitch(FACE, 'tone')} * facing); // 太く見える所でも、散りは広げない(筋がぼやけないように)
    vec3 p = q + rnd * dot(rnd, rnd) * (0.075 * (1.0 - 0.5 * own4.z) + 0.95 * loose * loose) * mix(0.45, 1.0, slim) * tight;
    p.y += ${byPitch(RISE, 'tone')} * (a + gone);
    p += stream(p) * (a * a * 0.13 + gone * (0.25 + 0.55 * gone)); // 流れながら、消えながら、ほどけていく
    p.yz += vec2(cos(turn0), sin(turn0)) * burstOut(gone, fract(aSeed.w * 61.0)) * 0.75; // 声の終わり: 大きいまま、外へ弾ける
    // 鋭い声: ふちから飛び散る
    float spray = step(1.0 - 0.25 * sharp, aSeed.w);
    p += (n + rnd * 0.4 + vec3(0.0, 0.5 * ${byPitch(RISE)}, 0.0)) * spray * sharp * 1.8 * (1.0 - exp(-a * 2.5));

    // 息の音: 面がほどけて、霧になる。弾ける音: 割れ目から、粒が飛ぶ
    float mist = fract(aSeed.z * 131.0), fly = step(0.5, fract(aSeed.w * 97.0)) * mist * mist;
    p += (n + rnd * 0.8) * (${f(MIST)} * own4.x * mist * (0.35 + 0.65 * (1.0 - exp(-a * 5.0))) + ${f(CRACK[1])} * own4.y * fly * (1.0 - exp(-a * 7.0))) * mix(0.45, 1.0, slim) * tight;

    // 大きな声: 羽根の先の粒が、回る向きへ振り飛ばされる
    p += (away + n * 0.45) * ${f(FLING)} * swell * swell * (1.0 - wild) * tipped * step(0.75, fract(aSeed.w * 37.0)) * fract(aSeed.z * 71.0) * (1.0 - exp(-a * 3.0)) * mix(0.5, 1.0, slim);
    // 高くて大きな声: もっと多くの粒が、もっと遠くへ。回転に遅れて、渦の腕を引く
    float far = ${f(WILD_FLING)} * wild * (1.0 - core) * arm * arm * (1.0 + 0.6 * hit) * tipped * step(0.55, fract(aSeed.w * 37.0)) * pow(fract(aSeed.z * 71.0), 1.6) * (1.0 - exp(-a * 5.0)) * mix(0.4, 1.0, slim);
    float late = turn0 + sign(twist) * ${f(WILD_LAG)} * far;
    p.yz += axis0 + (rad0 + far) * vec2(cos(late) * 0.95, sin(late)) - q.yz;
    p.x -= far * 0.35;
    p.y += ${byPitch(CENTER_Y, 'tone')} + B.x - ${f(WILD_DROP)} * wild * puff;
    p.x += ahead * 1.05 * uW; // 慣性
    p += fray(along(a) + ahead, rnd);
    vec2 spot = seen(p) + drift(along(a) + ahead, fract(aSeed.w * 149.0), fract(aSeed.y * 83.0)); // 右から入る波は、左右が逆

    // 光の向き + ふちの光 + 裏側は暗く。これで立体に見える
    n.x *= side;
    float light = pow(max(1e-4, dot(n, normalize(vec3(-0.35, 0.75, 0.55))) * 0.5 + 0.5), 2.4);
    float rim = pow(1.0 - min(abs(n.z), 1.0), 3.0);
    float shade = (0.1 + 1.3 * light + 0.15 * rim) * mix(1.0, smoothstep(-1.1, 0.5, q.z / max(slim, 0.3)), ${f(HIDE)});
    shade *= mix(1.0, smoothstep(-0.7, 0.6, q.z / max(slim, 0.3)), ${f(FACE_HIDE)} * facing);
    shade = mix(shade, 0.4, max(0.7 * loose, 0.8 * own4.x));
    shade *= 1.0 + 0.3 * own4.z;
    float even = pow(${f(TRAVEL / (EASE * (1 - Math.exp(-TRAVEL / EASE))))} * exp(-a / ${f(EASE)}), 0.6); // 先でゆっくりになる分、粒が集まって明るくなるのを直す
    vA = ${f(GAIN)} * shade * even * level * own.y * mix(${byPulse(PULSE_LIGHT, 'glow')}, ${byPulse(WILD_LIGHT, 'glow * glow')}, live * live) * (1.0 + 0.5 * hit);
    vA *= mix(1.0, mix(mix(${f(THIN_LIGHT)}, ${f(WILD_THIN)}, wild), 1.0, smoothstep(0.0, 0.45, along(a))), smoothstep(0.35, 1.0, tone)); // 細いと粒が集まるので、白くつぶれないように抑える(入口ほど強く)
    vA *= mix(1.0, 0.85, smoothstep(0.35, 1.0, tone));
    vA *= 1.0 - ${byPitch(EDGE, 'live * live')} * swell * pow(1.0 - min(abs(n.z), 1.0), 1.5); // 羽根の先が重なる所
    vA *= mix(1.0, smoothstep(0.0, 0.2, abs(wild - ${f(CORE_AT)})), inner) * mix(1.0, ${f(CORE_LIGHT)}, core);
    vA *= clamp(0.35 + 0.65 * puff, 0.5, 1.0); // くびれには粒が集まるので、抑える
    vA *= smoothstep(0.0, 0.18, b) * smoothstep(0.02, 0.5, h.y); // 先頭と、声の切れ目は、やわらかく
    vA *= open * melt(along(a) + ahead, fract(aSeed.z * 43.0), spot); // 向こう側で溶ける
    vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.6)}, p.y); // 水面へ届く前に消える
    vA *= underTop(spot.y) * evenAt();
    vA *= (0.5 + 0.5 * fract(aSeed.y * 19.0)) * burstLight(gone);
    vTone = mix(vTone, person, mix(${f(TONE_MIX[0])}, ${f(TONE_MIX[1])}, smoothstep(0.45, 0.95, 1.0 - min(abs(n.z), 1.0)))); // 縁ほど、その人の色
    float size = uPx * grainAt() * mix(0.0095, 0.0135, fract(aSeed.x * 29.0)) * (1.0 - 0.2 * own4.x); // どの粒もほぼ同じ細かさ
    gl_PointSize = max(1.0, size);
    vA = clamp(vA * min(1.0, size * size), 0.0, 3.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(spot.x * side, spot.y, 0.0, 1.0);
  }
`;
const FRAG = /* glsl */ `
  varying float vA;
  varying vec3 vTone;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = min(max(vA, 0.0), 3.0) * (1.0 - smoothstep(0.6, 1.0, d));
    gl_FragColor = vec4(vTone * a, 1.0);
    #include <colorspace_fragment>
  }
`;

// 話している人
interface Singer {
  on: boolean;
  quiet: number; // 最後に声が届いてからの秒数
  usual: number; // いつもの高さ
  known: number; // それを覚えてきた秒数
  raw: number; // いまの高さ
  odd: number | null; // 急に跳んだ高さ(測りまちがいかもしれない)
  oddAge: number;
  volume: number;
  db: number;
  usualDb: number;
  clarity: number;
  sharp: number;
  bands: number[]; // どの高さの音が強いか
  wave: number[] | null;
  sound: number[]; // 息, 弾ける音, 閉じた響き, 拍
  beats: number; // 拍が進んだ回数
  side: 1 | -1 | null; // スマホが決めた、入ってくる側
  stream: Stream | null;
  tone: number;
  own: number[]; // その人に決まった値(0〜1)
}
// ばねで追いかける値
const FOLLOWED = ['swell', 'glow', 'power', 'now', 'wind'] as const;
type Followed = (typeof FOLLOWED)[number];
interface Pulse {
  age: number;
  swell: number;
  glow: number;
  pitch: number;
  hit: number;
}
type Stream = ReturnType<typeof newStream>; // ひと続きの声が作る波
interface Chunk {
  owner: Stream | null;
  next: Stream | null; // これからの持ち主
  w: number;
}
const hzOf = (raw: number) => 70 * Math.pow(1000 / 70, raw); // 送られてくる高さ(0..1)→ Hz(voice-analysis.ts の F_LOW, F_HIGH と合わせる)
const between = (a: number, b: number) => a + Math.random() * (b - a);
const either = () => (Math.random() < 0.5 ? -1 : 1);
const wavePoint = (v: Singer, i: number) => v.wave?.[i] ?? Math.sin((i / 16) * Math.PI * 2);
function newStream(v: Singer, row: number, lean: number, pitch: number, loud: number) {
  return {
    by: v,
    row,
    on: true,
    clock: HEAD_START, // 流れの時間
    rate: RUSH,
    swell: 0, // いまの声の強さ(大きさ用)
    glow: 0, // 同じ(明るさ用)
    calm: loud, // 少し前までの声の強さ。これを急に超えたら、衝撃になる
    hit: 0, // 衝撃の強さ
    kick: 0, // いまの音の始まりが起こす衝撃
    loud: 0, // 少し前までの、いちばん大きかった声の強さ
    loudAge: 0, // それからの秒数
    falling: 0, // 小さくなり始めてからの秒数
    last: 0, // 終わりに弾ける強さ
    power: 0, // 竜巻を回す力。すぐ上がり、惰性でゆっくり下がる
    pulses: [] as Pulse[], // ここ少しの間の声の強さ。新しい順 { age, swell, glow, pitch, hit }
    age: 0,
    open: 1, // 入口の開き。声が止まると閉じる
    slid: 0, // 慣性で滑った量(流れの時間)
    turn: 0, // 話している間の時間(ゆったりしたうねりが進む)
    whirl: 0, // 竜巻が回った角度
    inner: 0, // 芯が、外側より余分に回った角度
    song: { on: true, loud: 0, asked: loud, pitch, hz: hzOf(v.raw), wave: [], clear: v.clarity, bright: v.sharp, hit: 0, spin: 0, side: 0 } as Singing, // 音に伝えること。いま見えているものと同じ
    turning: 1, // 回る速さ。声が止まると 0 へ
    pause: 0,
    have: 0, // 持っている粒のかたまりの数
    level: 0, // 見えている濃さ
    from: 0, // 話し始めた・止まったときの濃さ
    since: 0, // 話し始めて・止まってからの秒数
    again: false, // 短い間のあとの続きか
    gone: 0,
    env: 0.75,
    now: pitch, // 声の高さ
    wind: pitch ** 2, // 巻きのきつさ
    speed: { swell: 0, glow: 0, power: 0, now: 0, wind: 0 }, // それぞれが、いま動いている速さ
    sharp: v.sharp,
    clear: v.clarity,
    bands: [...v.bands],
    wave: Array.from({ length: 16 }, (_, i) => wavePoint(v, i)),
    breath: v.sound[0],
    burst: 0,
    hum: v.sound[2],
    lump: 1, // いまの音の太さ
    top: v.db, // 最近の、いちばん大きい所 (dB)
    beats: -1, // 数え終えた拍
    beatAge: 0, // いまの音が始まってからの秒数
    ripple: 0, // 波の位相
    step: -1, // 書き終えた目盛り
    slim: null as number | null,
    reach: loud, // 届く遠さ(0〜1)
    flow: between(0, 1), // 縁の粒が、逆向きに流れた量
    side: v.side ?? (Math.abs(lean) < 0.3 ? either() : lean > 0 ? -1 : 1), // 1 = 左から, -1 = 右から。スマホが決めていれば、手元の線と同じ側
    y: v.own[0] * 2 - 1,
    tilt: signed(v.own[1], 0.1, 0.6),
    curl: signed(v.own[2], 0.05, 0.3),
    twist: signed(v.own[3], 0.4, 1.3),
    phase: v.own[4] * 10,
  };
}

// その人の番号から、いつも同じ値を作る(0〜1 を 6 つ)
function ownOf(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return Array.from({ length: 6 }, () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9;
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  });
}
const signed = (n: number, low: number, high: number) => (n < 0.5 ? -1 : 1) * (low + Math.abs(n * 2 - 1) * (high - low)); // 0〜1 → ±(low〜high)

export function createVoiceBurst({ worldW }: { worldW: number }) {
  const dataTex = (data: Float32Array<ArrayBuffer>, w: number, h: number) => new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  const table = new Float32Array(TEX_W * STREAMS * 4);
  const tableTex = dataTex(table, TEX_W, STREAMS);
  const chunkData = new Float32Array(CHUNKS * 4).fill(-1);
  const chunkTex = dataTex(chunkData, CHUNKS, 1);
  tableTex.needsUpdate = chunkTex.needsUpdate = true;
  const uniforms = {
    uTable: { value: tableTex },
    uChunks: { value: chunkTex },
    uTones: { value: toneTex },
    uW: { value: worldW },
    uPx: { value: 200 },
    uWarm: { value: 1 },
    uFlip: { value: 0 },
  };

  const seed = new Float32Array(COUNT * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3)); // three.js が粒の数を知るため(位置はシェーダーで決まる)
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const points = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    })
  );
  points.frustumCulled = false;
  points.name = 'voice-dust';
  const group = new THREE.Group();
  group.name = 'voice';
  group.position.z = -3.5; // 床(-4)より手前、描いたものより奥
  group.add(points);
  let warm = 3; // 開いた直後の数フレームだけ、何も出さずに描いておく(最初の一声で、シェーダーの準備を待たせない)

  // ---------- 声 ----------
  const singers = new Map<string, Singer>();
  // 声の高さを、見た目の 0..1 にする: 話し声の範囲を広げ、その人のいつもの高さからの変化を混ぜる
  function feel(raw: number, usual: number) {
    const abs = clamp01((raw - SPEECH[0]) / (SPEECH[1] - SPEECH[0])),
      own = clamp01(0.5 + (raw - usual) / (2 * OWN_RANGE));
    return clamp01(0.5 + (mix(abs, own, OWN) - 0.5) * CONTRAST);
  }
  // 声の大きさも同じ: 決まった範囲の中での大きさに、その人のいつもの大きさからの差を混ぜる
  const toDb = (volume: number) => 20 * Math.log10(Math.max(volume / 5, 1e-5));
  function feelLoud(db: number, usual: number) {
    const abs = clamp01((db - LOUD_RANGE[0]) / (LOUD_RANGE[1] - LOUD_RANGE[0])),
      own = clamp01(0.5 + (db - usual) / (2 * OWN_LOUD_RANGE));
    return clamp01(0.5 + (mix(abs, own, OWN_LOUD) - 0.5) * LOUD_CONTRAST);
  }
  function hear(sourceId: string, d: Voice & { hue?: number }) {
    let v = singers.get(sourceId);
    if (!v) {
      if (!(d.volume > 0)) return;
      const raw = d.pitch ?? 0.5;
      // いつもの高さは、まだ分からない。話し声の真ん中との間から始める(最初の一声から、高い・低いが分かる)
      v = { on: false, quiet: 0, usual: mix(raw, (SPEECH[0] + SPEECH[1]) / 2, 0.5), known: 0, raw, odd: null, oddAge: 0, volume: 0, db: 0, usualDb: mix(toDb(d.volume), (LOUD_RANGE[0] + LOUD_RANGE[1]) / 2, 0.5), clarity: 0.8, sharp: 0.4, bands: new Array(BANDS).fill(0.6), wave: null, sound: [0, 0, 0, 0], beats: 0, side: null, stream: null, tone: 0, own: ownOf(sourceId) };
      singers.set(sourceId, v);
    }
    if (!(d.volume > 0)) {
      v.on = false;
      return;
    }
    const heard = d.pitch ?? v.raw;
    if (v.on && Math.abs(heard - v.raw) > JUMP && (v.odd === null || Math.abs(heard - v.odd) > JUMP / 2)) {
      v.odd = heard;
      v.oddAge = 0;
    } else if (v.on && Math.abs(heard - v.raw) <= JUMP || v.odd === null || v.oddAge >= JUMP_WAIT) {
      v.raw = heard;
      v.odd = null;
    }
    if (d.hue !== undefined) v.tone = toneOf(d.hue);
    v.quiet = 0;
    v.on = true;
    v.volume = clamp01(d.volume);
    v.db = toDb(v.volume);
    v.clarity = d.clarity ?? v.clarity;
    v.sharp = d.brightness ?? v.sharp;
    v.wave = d.wave ?? v.wave;
    if (d.sound) {
      if (d.sound[3] !== v.sound[3]) v.beats++;
      v.sound = [d.sound[0], Math.max(d.sound[1], v.sound[1]), d.sound[2], d.sound[3]]; // 弾ける音は短いので、使うまで取っておく
    }
    // 息や出し終わりの、音程のはっきりしない所では、前の口の形のまま
    if (v.clarity >= CERTAIN) v.bands = d.bands ?? (d.wave ? bandsOfWave(d.wave, 70 * (1000 / 70) ** v.raw) : v.bands);
    v.side = d.side ?? v.side;
    if (!v.stream) v.stream = begin(v);
  }
  // 端末が抜けたら、声が止まったのと同じ
  function leave(sourceId: string) {
    const v = singers.get(sourceId);
    if (v) v.on = false;
  }

  // ---------- 波 ----------
  const streams: Stream[] = [];
  const freeRows = Array.from({ length: STREAMS }, (_, i) => STREAMS - 1 - i);
  function finish(S: Stream) {
    streams.splice(streams.indexOf(S), 1);
    freeRows.push(S.row);
    if (S.by.stream === S) S.by.stream = null;
    for (const c of chunks) {
      if (c.next === S) c.next = null;
      if (c.owner === S) c.owner = null;
    }
  }
  function begin(v: Singer) {
    if (!freeRows.length) finish(streams.reduce((a, b) => (b.level < a.level ? b : a))); // いちばん消えかけのものを譲る
    let lean = 0; // 左右の偏り。少ないほうの側から入る
    for (const S of streams) lean += S.side * S.level;
    const S = newStream(v, freeRows.pop()!, lean, feel(v.raw, v.usual), feelLoud(v.db, v.usualDb));
    streams.push(S);
    return S;
  }
  // 今の声を記録する。通りすぎた目盛りと、次の目盛り(仮の値)まで書く
  function record(S: Stream, before: number, turns: number) {
    const last = Math.floor(S.clock / STEP) + 1;
    for (let j = Math.max(0, S.step + 1); j <= last; j++) {
      const o = (S.row * TEX_W + (j % STEPS) * CELLS) * 4;
      table[o] = S.now;
      table[o + 1] = S.env;
      table[o + 2] = clamp01(S.sharp * 1.2);
      table[o + 3] = clamp01(S.clear * 1.25 - 0.2);
      table[o + 4] = S.ripple + (j * STEP - before) * turns;
      table[o + 5] = S.slid;
      table[o + 6] = S.open;
      table[o + 7] = S.swell;
      for (let i = 0; i < BANDS; i++) table[o + 8 + i] = S.bands[i];
      table[o + 16] = S.breath;
      table[o + 17] = S.burst;
      table[o + 18] = S.hum;
      table[o + 19] = S.lump;
    }
    S.step = last - 1; // 次の目盛りは、着くまで書き直す
  }
  // 行きすぎないばね。動いている速さを覚えているので、行き先が変わっても、動きが途切れない
  function follow(S: Stream, key: Followed, to: number, ease: number, dt: number) {
    const rate = mix(Math.max(ease, EASE_START), ease, smooth(clamp01(S.age / START_TIME))),
      off = S[key] - to,
      push = (S.speed[key] + rate * off) * dt,
      left = Math.exp(-rate * dt);
    S.speed[key] = (S.speed[key] - rate * push) * left;
    S[key] = clamp01(to + (off + push) * left);
  }
  function advance(S: Stream, dt: number, speaking: number) {
    const v = S.by,
      near = (time: number) => 1 - Math.exp(-dt / time);
    const on = v.on && v.stream === S;
    if (on !== S.on) {
      // 話し始めた・止まった。濃さは、いまの所から続ける
      S.again = on;
      S.from = S.level;
      S.since = 0;
    }
    S.on = on;
    S.since += dt;
    S.age += dt;
    S.pause = S.on ? 0 : S.pause + dt;
    if (S.pause > JOIN && v.stream === S) v.stream = null; // 次に話したら、新しい波
    S.level = S.on ? mix(S.from, 1, smooth(clamp01(S.since / (S.again ? FADE_BACK : FADE_IN)))) : S.from * Math.pow(1 - clamp01(S.since / FADE_OUT), FADE_CURVE);
    S.gone = clamp01(S.gone + (S.on ? -dt / 0.4 : dt / FADE_OUT));

    const opening = S.clock < MIN_LENGTH;
    const wantRate = opening ? RUSH : S.on ? mix(1, mix(FLOW[0], FLOW[1], S.power), smooth(clamp01((S.clock - MIN_LENGTH) / 0.6))) : GLIDE;
    S.rate += (wantRate - S.rate) * near(S.on || opening ? 0.2 : BRAKE);
    S.open += ((S.on || opening ? 1 : 0) - S.open) * near(SETTLE);
    S.slid += dt * S.rate * (1 - S.open);
    S.turning += ((S.on ? 1 : 0) - S.turning) * near(SETTLE);
    S.turn += dt * S.turning;
    S.flow += dt * mix(0.12, 1, S.turning) * mix(...RIM_FLOW, S.power); // 足していくだけなので、声の大きさが変わっても、途切れずに速さだけが変わる
    // 角度は足していくだけなので、声の大きさが変わっても跳ばず、なめらかに加速する。向きは、らせんが前へ進んで見えるほう
    const spin = Math.sign(S.twist) * dt * S.turning * mix(WHIRL[0], mix(WHIRL[1], WILD_SPIN, S.now * S.now), Math.pow(S.power, 1.3));
    S.whirl -= spin;
    S.song.spin = (Math.abs(spin) / dt / (Math.PI * 2)) * STRANDS; // 羽根が通る回数(1 秒あたり)
    S.inner -= spin * CORE[2];
    if (S.on) {
      const asked = feelLoud(v.db, v.usualDb);
      S.falling = asked < S.swell - 0.06 ? S.falling + dt : 0;
      const waiting = S.falling > 0 && S.falling < KEEP; // 出し終わりかもしれない。大きさも高さも、まだ変えない
      const pitch = waiting ? S.now : feel(v.raw, v.usual),
        want = waiting ? S.swell : asked,
        light = waiting ? mix(asked, S.swell, KEEP_LIGHT) : asked, // 太さが待っている間も、すぐ応える
        pace = ([down, up]: Range, key: Followed) => (want > S[key] ? up : down);
      follow(S, 'now', pitch, EASE_PITCH, dt);
      follow(S, 'wind', S.now * S.now, EASE_WIND, dt);
      follow(S, 'swell', want, pace(EASE_LOUD, 'swell'), dt);
      follow(S, 'glow', light, light > S.glow ? EASE_LIGHT[1] : EASE_LIGHT[0], dt);
      follow(S, 'power', light, light > S.power ? EASE_SPIN[1] : EASE_SPIN[0], dt);
      S.loudAge += dt;
      if (S.swell >= S.loud) {
        S.loud = S.swell;
        S.loudAge = 0;
      } else if (S.loudAge > LAST_LOUD) S.loud += (S.swell - S.loud) * near(0.25);
      S.last *= 1 - near(0.15);
      S.sharp += (v.sharp - S.sharp) * near(0.1);
      S.clear += (v.clarity - S.clear) * near(0.1);
      for (let i = 0; i < BANDS; i++) S.bands[i] += (v.bands[i] - S.bands[i]) * near(S.age < 0.12 ? 0.02 : VOICE_MORPH); // 出だしは、最初の口の形へすぐ合わせる
      for (let i = 0; i < 16; i++) S.wave[i] += (wavePoint(v, i) - S.wave[i]) * near(0.25);
      // 1 音ごとの姿
      S.beatAge += dt;
      if (S.beats !== v.beats) {
        S.beats = v.beats;
        S.beatAge = 0;
        S.ripple = nextTurn(S.ripple);
        if (S.age > 0.1) S.kick = BEAT_HIT * asked; // 話し始めの 1 音は、入ってくる動きそのものが応える
      }
      S.breath += (v.sound[0] - S.breath) * near(SOUND_MORPH);
      S.hum += (v.sound[2] - S.hum) * near(SOUND_MORPH);
      S.burst = Math.max(v.sound[1], S.burst * (1 - near(0.025)));
      v.sound[1] = 0;
      S.top = Math.max(v.db, S.top - 6 * dt);
      S.lump += (lumpOf(v.db, S.top, S.age < 0.12 ? Infinity : S.beatAge) - S.lump) * near(SOUND_MORPH);
      // 急に大きくなったときの衝撃。話し始めは、ふわっと入るので、そのあとから
      S.calm += (want - S.calm) * near(0.15);
      const push = clamp01((want - S.calm) * 1.6) * smooth(clamp01((S.age - 0.3) / 0.2));
      const blow = Math.max(push, S.kick);
      S.hit += (blow - S.hit) * near(blow > S.hit ? HIT_UP : HIT_DOWN);
      S.kick *= 1 - near(0.04);
    } else {
      // 声が止まったら、しぼませずに、そのまま保って消す。変化の途中だったら、その動きをやわらかく止める
      // 小さくなりかけていたら、直前の大きさへ戻しながら、外へ弾けさせる
      S.last += (mix(...LAST_BURST, S.loud) - S.last) * near(0.03);
      S.falling = 0;
      for (const key of ['swell', 'glow'] as const) follow(S, key, Math.max(S.loud, S[key]), LAST_EASE, dt);
      for (const key of FOLLOWED) {
        if (key === 'swell' || key === 'glow') continue;
        S[key] = clamp01(S[key] + S.speed[key] * dt);
        S.speed[key] *= 1 - near(CARRY);
      }
      S.hit *= 1 - near(HIT_DOWN);
      S.lump += (1 - S.lump) * near(0.05);
      S.breath *= 1 - near(0.05);
      S.burst *= 1 - near(0.025);
    }
    if (S.on) S.env += (0.8 + 0.2 * Math.pow(v.volume, 0.45) - S.env) * near(0.08); // 声が止まったら、そのまま保つ
    const wantSlim = mix(1, SLIM, 1 - Math.exp(-Math.max(0, speaking - 1) / 6));
    S.slim = S.slim === null ? wantSlim : S.on ? S.slim + (wantSlim - S.slim) * near(0.8) : S.slim;

    for (const p of S.pulses) p.age += dt;
    S.pulses.unshift({ age: 0, swell: S.swell, glow: S.glow, pitch: S.now, hit: S.hit });
    while (S.pulses.length > 2 && S.pulses[S.pulses.length - 2].age > Math.max(PULSE_TRAVEL, PITCH_TRAVEL, HIT_TRAVEL)) S.pulses.pop();
    Object.assign(S.song, { on: S.on, loud: S.swell * S.level, pitch: S.now, wave: S.wave, clear: v.clarity, bright: S.sharp, hit: S.hit, side: S.side });
    if (S.on) Object.assign(S.song, { asked: feelLoud(v.db, v.usualDb), hz: hzOf(v.raw) }); // 止まったら、最後の声のまま
    const crowd = (1 - S.slim) / (1 - SLIM);
    const before = S.clock,
      turns = paceAt(S.beatAge, mix(CYCLES[0], CYCLES[1], S.now) / TRAVEL);
    S.clock += dt * S.rate;
    record(S, before, turns);
    S.ripple += (S.clock - before) * turns;

    const o = (S.row * TEX_W + STEPS * CELLS) * 4;
    table.set([S.clock, S.level, S.gone, S.side, S.y * mix(Y_SPREAD[0], Y_SPREAD[1], crowd), S.tilt * mix(1, FAN, crowd), S.curl, S.twist, S.phase, S.turn, S.slim, v.tone, S.slid, S.whirl, S.inner, S.wind], o);
    table[o + (4 + PULSES) * 4] = S.flow;
    table[o + (4 + PULSES) * 4 + 1] = S.last;
    S.reach += (S.swell - S.reach) * near(1 / EASE_REACH);
    table[o + (4 + PULSES) * 4 + 2] = mix(...FAR_BIG, S.reach);
    table[o + (4 + PULSES) * 4 + 3] = mix(1, FACE_CROWD, crowd);
    // 入口からの道のりの分だけ、前の声を並べる
    const strips = [['swell', PULSE_TRAVEL], ['glow', PULSE_TRAVEL], ['pitch', PITCH_TRAVEL], ['hit', HIT_TRAVEL]] as const;
    strips.forEach(([key, travel], strip) => {
      for (let i = 0, j = 0; i < PULSES; i++) {
        const back = (i / (PULSES - 1)) * travel;
        while (j < S.pulses.length - 1 && S.pulses[j + 1].age < back) j++;
        const A = S.pulses[j],
          B = S.pulses[j + 1] ?? A;
        const k = B.age > A.age ? clamp01((back - A.age) / (B.age - A.age)) : 0;
        table[o + 16 + PULSES * strip + i] = mix(A[key], B[key], k);
      }
    });
  }

  // ---------- 粒を分け合う ----------
  // かたまりは、持ち主が変わるとき、いったん消えてから移る。next = これからの持ち主
  const chunks = Array.from({ length: CHUNKS }, () => ({ owner: null, next: null, w: 0 }) as Chunk);
  function shareOut(dt: number, speaking: number) {
    const share = mix(ALONE, 1, 1 - Math.exp(-CROWD * (speaking - 1)));
    const target = speaking ? Math.max(1, Math.floor((CHUNKS * share) / speaking)) : 0; // 話している人は、全員同じ数
    for (const S of streams) S.have = 0;
    for (const c of chunks) if (c.next) c.next.have++;
    const needy = streams.filter((S) => S.on && S.have < target);
    if (needy.length) {
      // 空いているもの → 消えかけの波のもの → 持ちすぎている波のもの、の順に使う
      const rank = (c: Chunk) => (!c.next ? -1 : c.next.on ? 2 : c.next.level);
      const spare = chunks.filter((c) => !c.next || !c.next.on || c.next.have > target).sort((a, b) => rank(a) - rank(b));
      let i = 0;
      for (const c of spare) {
        while (needy.length && needy[i % needy.length].have >= target) needy.splice(i % needy.length, 1);
        if (!needy.length) break;
        if (c.next?.on && c.next.have <= target) continue;
        if (c.next) c.next.have--;
        c.next = needy[i++ % needy.length];
        c.next.have++;
      }
    }
    chunks.forEach((c, i) => {
      if (c.owner !== c.next) {
        c.w -= dt / HANDOVER;
        if (!c.owner || c.w <= 0) {
          c.owner = c.next;
          c.w = c.owner && c.owner.age < 0.05 ? 1 : 0; // 始まったばかりの波は、波そのものがふわっと現れる
        }
      } else if (c.owner) c.w = Math.min(1, c.w + dt / HANDOVER);
      chunkData[i * 4] = c.owner ? c.owner.row : -1;
      chunkData[i * 4 + 1] = clamp01(c.w);
    });
    chunkTex.needsUpdate = true;
  }

  function update(dt: number, { pixelsPerUnit = 200 }: { pixelsPerUnit?: number } = {}) {
    let speaking = 0;
    for (const [id, v] of singers) {
      v.quiet += dt;
      v.oddAge += dt;
      if (v.quiet > STALE) v.on = false;
      if (v.on) {
        speaking++;
        v.known += dt;
        const learn = 1 - Math.exp(-dt / Math.min(OWN_TIME[1], OWN_TIME[0] + v.known));
        v.usual += (v.raw - v.usual) * learn;
        v.usualDb += (v.db - v.usualDb) * learn;
      } else if (v.quiet > 20 && !v.stream) singers.delete(id); // しばらくは、いつもの高さと大きさを覚えておく
    }
    for (const S of [...streams]) {
      advance(S, dt, speaking);
      if (!S.on && S.level <= 0) finish(S);
    }
    if (streams.length) {
      shareOut(dt, speaking);
      tableTex.needsUpdate = true;
    }
    group.visible = streams.length > 0 || warm > 0; // 声がなければ、何も描かない
    uniforms.uWarm.value = streams.length ? 0 : 1;
    if (warm > 0) warm--;
    uniforms.uPx.value = pixelsPerUnit;
  }
  function resize(w: number) {
    uniforms.uW.value = w;
  }
  const flip = (on: boolean) => void (uniforms.uFlip.value = on ? 1 : 0); // 水に映る姿を描く間
  return { group, hear, leave, update, resize, flip, singing: () => streams.map((S) => S.song), presence: () => streams.reduce((most, S) => Math.max(most, S.level), 0) };
}
