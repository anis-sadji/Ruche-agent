// What the person reads when a turn ends without a normal answer, in every
// language of the interface.

// The three fixed placeholder replies below (Stop with partial text, Stop
// with nothing streamed yet, a turn-ending error) used to be hardcoded
// French with a literal "--" separator -- same class of issue as
// providers.ts's RATE_LIMIT_PREFIX/FALLBACK (translated per Settings >
// language, no "--"), fixed here the same way rather than inventing a
// different pattern. Keys match RATE_LIMIT_PREFIX's language set exactly.
export const INTERRUPTED_SUFFIX: Record<string, string> = {
  ar: 'تم إيقافه',
  ca: 'interromput',
  de: 'unterbrochen',
  en: 'interrupted',
  es: 'interrumpido',
  fr: 'interrompu',
  it: 'interrotto',
  ja: '中断',
  'ko-KR': '중단됨',
  no: 'avbrutt',
  pt: 'interrompido',
  tr: 'durduruldu',
  uk: 'перервано',
  'zh-CN': '已中断',
  'zh-TW': '已中斷'
};
export const GENERIC_TURN_FAILURE: Record<string, string> = {
  ar: 'فشل: لم تتم معالجة هذا الطلب، أعد المحاولة إذا لزم الأمر',
  ca: 'error: aquesta sol·licitud no s\'ha processat, torna-ho a provar si cal',
  de: 'fehlgeschlagen: diese Anfrage wurde nicht verarbeitet, bei Bedarf erneut versuchen',
  en: 'failed: this request was not processed, try again if needed',
  es: 'fallo: esta solicitud no se procesó, inténtalo de nuevo si es necesario',
  fr: 'échec : cette demande n\'a pas été traitée, réessayez si besoin',
  it: 'fallito: questa richiesta non è stata elaborata, riprova se necessario',
  ja: '失敗:このリクエストは処理されませんでした。必要であれば再試行してください',
  'ko-KR': '실패: 이 요청은 처리되지 않았습니다. 필요하면 다시 시도하세요',
  no: 'mislyktes: denne forespørselen ble ikke behandlet, prøv igjen om nødvendig',
  pt: 'falha: esta solicitação não foi processada, tente novamente se necessário',
  tr: 'başarısız: bu istek işlenmedi, gerekirse tekrar deneyin',
  uk: 'помилка: цей запит не було оброблено, спробуйте ще раз за потреби',
  'zh-CN': '失败：此请求未被处理，如需要请重试',
  'zh-TW': '失敗：此請求未被處理，如需要請重試'
};
export const STUCK_LOOP_MESSAGE: Record<string, string> = {
    ar: 'لقد واجهت مشكلة، يرجى المحاولة لاحقًا.',
    ca: 'He trobat un problema, si us plau, torneu-ho a provar més tard.',
    de: 'Ich bin auf ein Problem gestoßen, bitte versuchen Sie es später noch einmal.',
    en: 'I encountered a problem, please try again later.',
    es: 'He encontrado un problema, por favor, inténtalo de nuevo más tarde.',
    fr: "J'ai rencontré un problème veuillez essayer ultérieurement",
    it: 'Ho riscontrato un problema, per favore riprova più tardi.',
    ja: '問題が発生しました。後でもう一度お試しください。',
    'ko-KR': '문제가 발생했습니다. 나중에 다시 시도해 주세요.',
    no: 'Jeg har støtt på et problem, vennligst prøv igjen senere.',
    pt: 'Encontrei um problema, por favor, tente novamente mais tarde.',
    tr: 'Bir sorunla karşılaştım, lütfen daha sonra tekrar deneyin.',
    uk: 'Я зіткнувся з проблемою, будь ласка, спробуйте пізніше.',
    'zh-CN': '我遇到了一个问题，请稍后再试。',
    'zh-TW': '我遇到了一個問題，請稍後再試。'
  };
// Explicit bug report, root-caused live from a real conversation: hitting
// MAX_TURNS while the model was still mid-tool-calls (never reached a plain-
// text answer) used to just `return ''` with no onEvent call at all -- the
// turn visibly "stopped" with nothing shown, the one exit path out of this
// whole function (normal completion, Stop, provider error, stuck-loop
// detection) that left the person with zero explanation. Same "never leave
// an unanswered request dangling in history" principle as the 429 fix
// referenced above.
export const MAX_TURNS_EXHAUSTED: Record<string, string> = {
  ar: 'توقف: تم الوصول إلى الحد الأقصى للخطوات قبل الانتهاء',
  ca: 'aturat: s\'ha arribat al límit de passos abans d\'acabar',
  de: 'gestoppt: das Schrittlimit wurde erreicht, bevor die Aufgabe abgeschlossen war',
  en: 'stopped: reached the step limit before finishing',
  es: 'detenido: se alcanzó el límite de pasos antes de terminar',
  fr: 'arrêté : la limite d\'étapes a été atteinte avant la fin',
  it: 'fermato: raggiunto il limite di passaggi prima del completamento',
  ja: '停止:完了前にステップ数の上限に達しました',
  'ko-KR': '중지됨: 완료 전에 단계 한도에 도달했습니다',
  no: 'stoppet: nådde stegsgrensen før oppgaven var ferdig',
  pt: 'parado: o limite de etapas foi atingido antes de terminar',
  tr: 'durduruldu: bitirmeden önce adım sınırına ulaşıldı',
  uk: 'зупинено: досягнуто ліміту кроків до завершення',
  'zh-CN': '已停止：完成前已达到步骤上限',
  'zh-TW': '已停止：完成前已達到步驟上限'
};
