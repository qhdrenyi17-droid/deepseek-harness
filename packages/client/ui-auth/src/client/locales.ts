/** `auth` namespace dictionaries. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'title': '访问受限',
  'subtitle': '此实例需要密码才能访问。请输入部署时设置的密码后继续。',
  'password.label': '密码',
  'password.placeholder': '输入密码',
  'action.login': '登录',
  'action.checking': '验证中…',
  'error.invalid': '密码不正确，请重试。',
  'forgot.link': '忘记密码？',
  'recover.title': '通过安全问题找回',
  'recover.subtitle': '回答部署时设置的全部安全问题即可进入。',
  'recover.back': '返回密码登录',
  'answer.placeholder': '答案',
  'recover.action': '提交答案',
  'recover.checking': '验证中…',
  'error.recover': '答案不正确，请重试。',
} satisfies Record<string, string>

/** The auth namespace key union. */
export type AuthKey = keyof typeof zh

/** The namespace id used by the register call and dictionary registration. */
export const NS = 'auth' as const

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'title': 'Access restricted',
  'subtitle': 'This instance requires a password. Enter the password configured at deployment to continue.',
  'password.label': 'Password',
  'password.placeholder': 'Enter the password',
  'action.login': 'Sign in',
  'action.checking': 'Checking…',
  'error.invalid': 'The password is not correct. Try again.',
  'forgot.link': 'Forgot the password?',
  'recover.title': 'Recover access with security questions',
  'recover.subtitle': 'Answer every security question configured at deployment to enter.',
  'recover.back': 'Back to password login',
  'answer.placeholder': 'Answer',
  'recover.action': 'Submit answers',
  'recover.checking': 'Checking…',
  'error.recover': 'The answers are not correct. Try again.',
} satisfies Record<AuthKey, string>
