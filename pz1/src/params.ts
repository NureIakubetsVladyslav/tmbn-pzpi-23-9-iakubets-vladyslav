/** Параметри мережі. Вони мають збігатися на всіх вузлах, інакше вузли не визнають блоки одне одного. */
export const CHAIN_ID = "nurecoin-1";

/** Винагорода за блок без урахування комісій. */
export const BLOCK_REWARD = 50;

/** Складність – це середня кількість хешів, потрібна для блоку. 16 разів = один шістнадцятковий нуль. */
export const INITIAL_DIFFICULTY = Number(process.env.NC_INITIAL_DIFFICULTY ?? 2 ** 18); // тести беруть меншу
export const MIN_DIFFICULTY = 2 ** 8;

/** Кожні RETARGET_INTERVAL блоків складність коригується до середнього часу TARGET_BLOCK_MS. */
export const RETARGET_INTERVAL = 10;
export const TARGET_BLOCK_MS = 10_000;
/** За один раз складність змінюється не більше ніж у 4 рази, щоб один збій годинника її не зламав. */
export const MAX_RETARGET_FACTOR = 4;

/** Обмеження розміру транзакцій блоку в байтах (додаткове завдання: відбір за комісією). */
export const MAX_BLOCK_BYTES = 4_096;

/** Блок із майбутнього приймається, лише якщо годинники розійшлися не більше ніж на 2 хвилини. */
export const MAX_FUTURE_MS = 120_000;

export const GENESIS_TIMESTAMP = Date.UTC(2026, 11, 1);
