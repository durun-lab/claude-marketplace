// 起動・切替・メモリを通知領域に出すかを決める。

/** 窓のボタンの文字が読める幅と、ボタンの間。 */
const READABLE_TASK = 100;
const TASK_GAP = 3;

/** room は、この表示を隠したときに窓のボタンが使える幅。出しても全部のボタンが読める幅を保てるなら true。 */
export const metricsFit = (room: number, own: number, tasks: number): boolean => tasks === 0 || room - own >= tasks * (READABLE_TASK + TASK_GAP) - TASK_GAP;
