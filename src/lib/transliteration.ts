const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

export function transliterateCyrillicToLatin(input: string): string {
  return input
    .split('')
    .map((char) => {
      const lower = char.toLowerCase();
      const mapped = CYRILLIC_TO_LATIN[lower];

      if (!mapped) return char;

      return char === lower
        ? mapped
        : mapped.charAt(0).toUpperCase() + mapped.slice(1);
    })
    .join('');
}

export function buildTransliterationVariants(input: string): string[] {
  const translit = transliterateCyrillicToLatin(input);

  if (translit === input) {
    return [input];
  }

  return Array.from(new Set([input, translit]));
}
