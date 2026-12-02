/** Ошибки базы знаний (29.4.1, H-01); HTTP-статусы — `handle-errors.ts`. */
export class KbError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'KbError'
  }
}

/** Нет статьи; для сайта помощи — и черновик, и архив, и чужая ссылка предпросмотра (404). */
export const kbArticleNotFound = () => new KbError('kb.article_not_found', 'Статья не найдена')
/** Нет раздела по адресу запроса (404). */
export const kbSectionNotFound = () => new KbError('kb.section_not_found', 'Раздел не найден')
/** Раздел из тела запроса не существует (422). */
export const kbSectionInvalid = () => new KbError('kb.section_invalid', 'Раздел не найден')
/** Адрес занят: текущий или прежний адрес другой статьи (409). */
export const kbSlugTaken = () => new KbError('kb.slug_taken', 'Адрес уже занят')
/** Адрес раздела занят (409). */
export const kbSectionSlugTaken = () =>
  new KbError('kb.section_slug_taken', 'Раздел с таким адресом уже есть')
/** Статью изменил другой сотрудник: `version` не совпал (409). */
export const kbStale = () =>
  new KbError('kb.stale', 'Статья изменена другим сотрудником: обновите страницу')
/** Недопустимый переход статуса (409). */
export const kbStatusTransition = () =>
  new KbError('kb.status_transition', 'Такой переход статуса недоступен')
