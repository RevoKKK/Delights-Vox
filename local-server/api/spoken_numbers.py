import re
from typing import Any, Dict, List

MAX_LOGGED_NUMBER_CHANGES = 80

EN_DIGITS = ("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")
EN_TEENS = (
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
)
EN_TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")
EN_SCALES = ("", "thousand", "million", "billion", "trillion")

MM_DIGITS = ("သုည", "တစ်", "နှစ်", "သုံး", "လေး", "ငါး", "ခြောက်", "ခုနစ်", "ရှစ်", "ကိုး")

BURMESE_TEN_UNITS = (
    "ရာခိုင်နှုန်း",
    "ကီလိုမီတာ",
    "စင်တီမီတာ",
    "မီလီမီတာ",
    "ကီလိုဂရမ်",
    "မီလီဂရမ်",
    "မီလီလီတာ",
    "ကျပ်သား",
    "ပန်းကန်",
    "ပုလင်း",
    "ဘီလီယံ",
    "မီလီယံ",
    "စက္ကန့်",
    "ချောင်း",
    "ဒေါ်လာ",
    "ကီလို",
    "ဒီဂရီ",
    "ယောက်",
    "ကောင်",
    "စောင်",
    "ဆောင်",
    "ပွင့်",
    "နေရာ",
    "ခေါက်",
    "သောင်း",
    "မိနစ်",
    "နာရီ",
    "ရာစု",
    "လက်မ",
    "မီတာ",
    "ပိဿာ",
    "လီတာ",
    "ဂါလံ",
    "ဂါလန်",
    "ယူရို",
    "ကုဋေ",
    "ဂရမ်",
    "မျိုး",
    "ကြိမ်",
    "ပိုင်း",
    "ချက်",
    "ချပ်",
    "ပြား",
    "လွှာ",
    "ရွက်",
    "ခွက်",
    "ဇွန်း",
    "ထုပ်",
    "ထည်",
    "ကွက်",
    "တန်း",
    "မှတ်",
    "နှစ်",
    "ကျပ်",
    "ပေါင်",
    "သိန်း",
    "သန်း",
    "ကိုက်",
    "မိုင်",
    "လုံး",
    "အုပ်",
    "ပုဒ်",
    "စင်း",
    "ခန်း",
    "ထပ်",
    "ဘူး",
    "ဗူး",
    "ဖွဲ့",
    "ပတ်",
    "ရက်",
    "ဘတ်",
    "ယွမ်",
    "ယန်း",
    "သား",
    "ဧက",
    "တန်",
    "ဝပ်",
    "ဗို့",
    "ပါး",
    "စီး",
    "ပင်",
    "စုံ",
    "တွဲ",
    "ဦး",
    "ခု",
    "ရံ",
    "စု",
    "ခါ",
    "ဆ",
    "လ",
    "ပေ",
)

MYANMAR_COMBINING = r"\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D"
BURMESE_TEN_BEFORE_UNIT_RE = re.compile(
    rf"(?<![၀-၉.])၁၀([ \t]*)(?=(?:{'|'.join(BURMESE_TEN_UNITS)})(?![{MYANMAR_COMBINING}]|[\u1000-\u1021]\u103A))"
)

MYANMAR_ZERO_CODE = 0x1040
MYANMAR_NINE_CODE = 0x1049


def burmese_digits_to_ascii(raw: str) -> str:
    out = []
    for ch in raw:
        code = ord(ch)
        if MYANMAR_ZERO_CODE <= code <= MYANMAR_NINE_CODE:
            out.append(str(code - MYANMAR_ZERO_CODE))
        else:
            out.append(ch)
    return "".join(out)


def _is_latin_word_char(ch: str) -> bool:
    return bool(ch and (("A" <= ch <= "Z") or ("a" <= ch <= "z") or ch == "_"))


def _is_ascii_digit(ch: str) -> bool:
    return bool(ch and "0" <= ch <= "9")


def _is_myanmar_char(ch: str) -> bool:
    if not ch:
        return False
    code = ord(ch)
    return (0x1000 <= code <= 0x103F) or (0x104A <= code <= 0x109F)


def _is_embedded_ascii_token(full: str, start: int, length: int) -> bool:
    before = full[start - 1] if start > 0 else ""
    before2 = full[start - 2] if start > 1 else ""
    after = full[start + length] if start + length < len(full) else ""
    after2 = full[start + length + 1] if start + length + 1 < len(full) else ""

    if _is_latin_word_char(before) or _is_latin_word_char(after):
        return True
    if before == "-" and _is_latin_word_char(before2):
        return True
    if before == "." and _is_ascii_digit(before2):
        return True
    if after == "." and _is_ascii_digit(after2):
        return True
    return False


def _pad_for_neighbor(spoken: str, full: str, start: int, length: int) -> str:
    before = full[start - 1] if start > 0 else ""
    after = full[start + length] if start + length < len(full) else ""
    lead = " " if _is_myanmar_char(before) else ""
    trail = " " if _is_myanmar_char(after) else ""
    return f"{lead}{spoken}{trail}"


def _english_under_100(n: int) -> str:
    if n < 10:
        return EN_DIGITS[n]
    if n < 20:
        return EN_TEENS[n - 10]
    tens, ones = divmod(n, 10)
    return EN_TENS[tens] if ones == 0 else f"{EN_TENS[tens]}-{EN_DIGITS[ones]}"


def _english_under_1000(n: int) -> str:
    hundreds, rem = divmod(n, 100)
    parts: List[str] = []
    if hundreds > 0:
        parts.append(f"{EN_DIGITS[hundreds]} hundred")
    if rem > 0:
        parts.append(_english_under_100(rem))
    return " ".join(parts)


def integer_to_english_words(value: int) -> str:
    rounded = int(value)
    if rounded == 0:
        return EN_DIGITS[0]
    if rounded < 0:
        return f"minus {integer_to_english_words(abs(rounded))}"
    chunks: List[str] = []
    remaining = rounded
    scale_idx = 0
    while remaining > 0 and scale_idx < len(EN_SCALES):
        group = remaining % 1000
        if group > 0:
            words = _english_under_1000(group)
            scale = EN_SCALES[scale_idx]
            chunks.insert(0, f"{words} {scale}" if scale else words)
        remaining //= 1000
        scale_idx += 1
    return " ".join(chunks)


def _english_year_words(year: int) -> str:
    if year == 2000:
        return "two thousand"
    if 2000 < year < 2010:
        return f"two thousand {EN_DIGITS[year - 2000]}"
    century, tail = divmod(year, 100)
    if tail == 0:
        return f"{_english_under_100(century)} hundred"
    if tail < 10:
        return f"{_english_under_100(century)} oh {EN_DIGITS[tail]}"
    return f"{_english_under_100(century)} {_english_under_100(tail)}"


def _english_digits_by_char(raw: str) -> str:
    tokens: List[str] = []
    for ch in raw:
        if ch == "+":
            tokens.append("plus")
        elif "0" <= ch <= "9":
            tokens.append(EN_DIGITS[int(ch)])
    return " ".join(tokens)


def _english_decimal_words(int_str: str, frac_str: str) -> str:
    try:
        int_val = int(int_str.replace(",", ""))
    except ValueError:
        return f"{int_str}.{frac_str}"
    frac_words = " ".join(EN_DIGITS[int(d)] for d in frac_str)
    return f"{integer_to_english_words(int_val)} point {frac_words}"


def _burmese_under_100(n: int, omit_one_in_teens: bool = True) -> str:
    if n < 10:
        return MM_DIGITS[n]
    tens, ones = divmod(n, 10)
    if tens == 1 and ones > 0 and omit_one_in_teens:
        return f"ဆယ့်{MM_DIGITS[ones]}"
    return f"{MM_DIGITS[tens]}ဆယ်" if ones == 0 else f"{MM_DIGITS[tens]}ဆယ့်{MM_DIGITS[ones]}"


def _burmese_under_1000(n: int) -> str:
    if n < 100:
        return _burmese_under_100(n, True)
    hundreds, rem = divmod(n, 100)
    if rem == 0:
        return f"{MM_DIGITS[hundreds]}ရာ"
    if rem < 10 or rem % 10 == 0:
        return f"{MM_DIGITS[hundreds]}ရာ့{_burmese_under_100(rem, False)}"
    return f"{MM_DIGITS[hundreds]}ရာ{_burmese_under_100(rem, False)}"

def integer_to_burmese_words(value: int) -> str:
    rounded = int(value)
    if rounded == 0:
        return MM_DIGITS[0]
    if rounded < 0:
        return f"အနုတ် {integer_to_burmese_words(abs(rounded))}"

    parts: List[str] = []
    rem = rounded

    crore = rem // 10_000_000
    if crore > 0:
        parts.append(f"{integer_to_burmese_words(crore)} ကုဋေ")
        rem %= 10_000_000

    million = rem // 1_000_000
    if million > 0:
        parts.append(f"{MM_DIGITS[million]}သန်း")
        rem %= 1_000_000

    lakh = rem // 100_000
    if lakh > 0:
        parts.append(f"{MM_DIGITS[lakh]}သိန်း")
        rem %= 100_000

    ten_thousand = rem // 10_000
    if ten_thousand > 0:
        parts.append(f"{MM_DIGITS[ten_thousand]}သောင်း")
        rem %= 10_000

    thousand = rem // 1_000
    if thousand > 0:
        rest = rem % 1_000
        parts.append(f"{MM_DIGITS[thousand]}ထောင့်" if rest > 0 else f"{MM_DIGITS[thousand]}ထောင်")
        rem = rest

    if rem > 0:
        parts.append(_burmese_under_1000(rem))

    return " ".join(parts)


def _burmese_year_words(year: int) -> str:
    if year == 2000:
        return "နှစ်ထောင်"
    if 2000 < year < 2010:
        return f"နှစ်ထောင့်{MM_DIGITS[year - 2000]}"
    if 2010 <= year <= 2099:
        return f"နှစ်ထောင့်{_burmese_under_100(year - 2000, True)}"
    hundreds = (year % 1000) // 100
    tail = year % 100
    parts = ["ထောင့်", f"{MM_DIGITS[hundreds]}ရာ"]
    if tail > 0:
        parts.append(_burmese_under_100(tail, True))
    return "".join(parts)

def _burmese_digits_by_char(raw: str) -> str:
    ascii_str = burmese_digits_to_ascii(raw)
    tokens: List[str] = []
    for ch in ascii_str:
        if ch == "+":
            tokens.append("အပေါင်း")
        elif "0" <= ch <= "9":
            tokens.append(MM_DIGITS[int(ch)])
    return " ".join(tokens)


def _burmese_decimal_words(int_str: str, frac_str: str) -> str:
    try:
        int_val = int(burmese_digits_to_ascii(int_str).replace(",", ""))
    except ValueError:
        return f"{int_str}.{frac_str}"
    frac_words = " ".join(MM_DIGITS[int(d)] for d in burmese_digits_to_ascii(frac_str))
    return f"{integer_to_burmese_words(int_val)} ဒသမ {frac_words}"


def convert_spoken_numbers(text: str) -> Dict[str, Any]:
    changes: List[Dict[str, str]] = []
    logged_keys: set[str] = set()

    def record(source: str, spoken: str, reason: str) -> None:
        clean_spoken = spoken.strip()
        if not clean_spoken or source == clean_spoken:
            return
        key = f"{source}=>{clean_spoken}"
        if key in logged_keys or len(changes) >= MAX_LOGGED_NUMBER_CHANGES:
            return
        logged_keys.add(key)
        changes.append({"source": source, "spoken": clean_spoken, "reason": reason})

    out = text

    # 1. Myanmar phone numbers (English & Burmese digits)
    def _rep_en_phone(m: re.Match) -> str:
        raw = m.group(0)
        if _is_embedded_ascii_token(out, m.start(), len(raw)):
            return raw
        spoken = _english_digits_by_char(raw)
        record(raw, spoken, "Phone number (English digits)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"(?:\+95\s*[- ]?\s*9|09)(?:[\s-]?[0-9]){7,9}", _rep_en_phone, out)

    def _rep_mm_phone(m: re.Match) -> str:
        raw = m.group(0)
        spoken = _burmese_digits_by_char(raw)
        record(raw, spoken, "Phone number (Burmese digits)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"(?:\+၉၅\s*[- ]?\s*၉|၀၉)(?:[\s-]?[၀-၉]){7,9}", _rep_mm_phone, out)

    # 2. USD currency
    def _rep_usd(m: re.Match) -> str:
        raw, dollars_raw, cents_raw = m.group(0), m.group(1), m.group(2)
        after = out[m.end()] if m.end() < len(out) else ""
        after2 = out[m.end() + 1] if m.end() + 1 < len(out) else ""
        if _is_latin_word_char(after) or (after == "." and _is_ascii_digit(after2)):
            return raw
        dollars = int(dollars_raw.replace(",", ""))
        cents = int(cents_raw.ljust(2, "0")) if cents_raw else 0
        parts: List[str] = []
        if dollars > 0 or cents == 0:
            parts.append(f"{integer_to_english_words(dollars)} {'dollar' if dollars == 1 else 'dollars'}")
        if cents > 0:
            parts.append(f"{integer_to_english_words(cents)} {'cent' if cents == 1 else 'cents'}")
        spoken = " ".join(parts)
        record(raw, spoken, "Currency (USD)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"\$([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?", _rep_usd, out)

    # 3. Percentages (English & Burmese)
    def _rep_en_pct(m: re.Match) -> str:
        raw, int_part, frac_part = m.group(0), m.group(1), m.group(2)
        if _is_embedded_ascii_token(out, m.start(), len(raw)):
            return raw
        num_words = (
            _english_decimal_words(int_part, frac_part)
            if frac_part
            else integer_to_english_words(int(int_part.replace(",", "")))
        )
        spoken = f"{num_words} percent"
        record(raw, spoken, "Percentage (English)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?%", _rep_en_pct, out)

    def _rep_mm_pct(m: re.Match) -> str:
        raw, int_part, frac_part = m.group(0), m.group(1), m.group(2)
        numeric = int(burmese_digits_to_ascii(int_part).replace(",", ""))
        is_ten = (not frac_part) and numeric == 10
        num_words = (
            _burmese_decimal_words(int_part, frac_part)
            if frac_part
            else ("ဆယ်" if is_ten else integer_to_burmese_words(numeric))
        )
        spoken = "ဆယ်ရာခိုင်နှုန်း" if is_ten else f"{num_words} ရာခိုင်နှုန်း"
        record(raw, spoken, "Percentage (Burmese)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"([၀-၉]{1,3}(?:,[၀-၉]{3})+|[၀-၉]+)(?:\.([၀-၉]+))?%", _rep_mm_pct, out)

    # 4. ASCII numbers
    def _rep_en_num(m: re.Match) -> str:
        raw, int_part, frac_part = m.group(0), m.group(1), m.group(2)
        if _is_embedded_ascii_token(out, m.start(), len(raw)):
            return raw
        if frac_part is not None:
            spoken = _english_decimal_words(int_part, frac_part)
            record(raw, spoken, "Decimal number (English)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        if len(int_part) > 1 and int_part.startswith("0") and "," not in int_part:
            spoken = _english_digits_by_char(int_part)
            record(raw, spoken, "Digit sequence (English)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        numeric = int(int_part.replace(",", ""))
        if numeric > 999_999_999_999:
            return raw
        if "," not in int_part and len(int_part) == 4 and 1900 <= numeric <= 2099:
            spoken = _english_year_words(numeric)
            record(raw, spoken, "Year (English)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        spoken = integer_to_english_words(numeric)
        record(raw, spoken, "Number (English)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?", _rep_en_num, out)

    # 4.5. Standalone Burmese ၁၀ before unit -> ဆယ်
    def _rep_mm_ten(m: re.Match) -> str:
        before = out[m.start() - 1] if m.start() > 0 else ""
        lead = " " if _is_myanmar_char(before) else ""
        record("၁၀", "ဆယ်", "Number before unit (Burmese)")
        return f"{lead}ဆယ်"

    out = BURMESE_TEN_BEFORE_UNIT_RE.sub(_rep_mm_ten, out)

    # 4.8. Burmese year (1900-2099) + ခုနှစ် -> no space inside year or before ခုနှစ်
    def _rep_mm_year_suffix(m: re.Match) -> str:
        raw = m.group(0)
        year_digits = m.group(1)
        numeric = int(burmese_digits_to_ascii(year_digits))
        if not (1900 <= numeric <= 2099):
            return raw
        before = out[m.start() - 1] if m.start() > 0 else ""
        lead = " " if _is_myanmar_char(before) else ""
        spoken = f"{_burmese_year_words(numeric)}ခုနှစ်"
        record(raw, spoken, "Year (Burmese)")
        return f"{lead}{spoken}"

    out = re.sub(r"(?<![၀-၉.,])([၁၂][၀-၉]{3})[ \t]*ခုနှစ်", _rep_mm_year_suffix, out)

    # 5. Burmese numbers
    def _rep_mm_num(m: re.Match) -> str:
        raw, int_part, frac_part = m.group(0), m.group(1), m.group(2)
        before = out[m.start() - 1] if m.start() > 0 else ""
        before2 = out[m.start() - 2] if m.start() > 1 else ""
        after = out[m.end()] if m.end() < len(out) else ""
        after2 = out[m.end() + 1] if m.end() + 1 < len(out) else ""
        if (before == "." and bool(re.match(r"[၀-၉]", before2))) or (after == "." and bool(re.match(r"[၀-၉]", after2))):
            return raw
        if frac_part is not None:
            spoken = _burmese_decimal_words(int_part, frac_part)
            record(raw, spoken, "Decimal number (Burmese)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        ascii_int = burmese_digits_to_ascii(int_part)
        if len(ascii_int) > 1 and ascii_int.startswith("0") and "," not in ascii_int:
            spoken = _burmese_digits_by_char(int_part)
            record(raw, spoken, "Digit sequence (Burmese)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        numeric = int(ascii_int.replace(",", ""))
        if numeric > 999_999_999_999:
            return raw
        if "," not in int_part and len(ascii_int) == 4 and 1900 <= numeric <= 2099:
            spoken = _burmese_year_words(numeric)
            record(raw, spoken, "Year (Burmese)")
            return _pad_for_neighbor(spoken, out, m.start(), len(raw))
        spoken = integer_to_burmese_words(numeric)
        record(raw, spoken, "Number (Burmese)")
        return _pad_for_neighbor(spoken, out, m.start(), len(raw))

    out = re.sub(r"([၀-၉]{1,3}(?:,[၀-၉]{3})+|[၀-၉]+)(?:\.([၀-၉]+))?", _rep_mm_num, out)

    return {"text": out, "changes": changes}
