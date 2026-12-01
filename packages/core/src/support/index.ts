export {
  platformSupportService,
  runSupportAutoClose,
  supportLinkService,
  supportService,
  type SupportClock,
} from './service'
export * from './errors'
export { setSupportEmailSender, type SupportEmail } from './delivery'
export {
  cleanupSupportUploads,
  supportAttachmentService,
  supportContextService,
} from './attachments'
export {
  getSupportStorage,
  readSupportStorageConfig,
  setSupportStorage,
  type SupportObjectStorage,
} from './storage'
