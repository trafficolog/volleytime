export class OrganizationError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'OrganizationError'
  }
}
export class OrganizationNotFoundError extends OrganizationError {
  constructor(orgId: number | string) {
    super('organization.not_found', `Organization ${orgId} not found`)
  }
}
export class OrganizationArchivedError extends OrganizationError {
  constructor() {
    super('organization.archived', 'Organization is archived')
  }
}
export class OrganizationSubscriptionsDisabledError extends OrganizationError {
  constructor() {
    super('organization.subscriptions_disabled', 'Subscriptions are disabled for this organization')
  }
}
export class OrganizationInvalidSettingsError extends OrganizationError {
  constructor(message: string) {
    super('organization.invalid_settings', message)
  }
}
export class SlugTakenError extends OrganizationError {
  constructor(slug: string) {
    super('organization.slug_taken', `Slug "${slug}" is already taken`)
  }
}
/** Режим Mini App, которого роль участника в группе не даёт (30.1.3, M-25). */
export class MemberModeUnavailableError extends OrganizationError {
  constructor(mode: string) {
    super('membership.mode_unavailable', `Mode ${mode} is not available for this role`)
  }
}
