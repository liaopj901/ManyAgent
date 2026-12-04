import type { ThemeConfig } from 'antd'
import { colors, fontFamily } from './tokens'

/** Ant Design 只提供基础变量；画布与外壳共用同一组中文间距和状态色。 */
export const antdTheme: ThemeConfig = {
  token: {
    colorPrimary: colors.accent,
    colorInfo: colors.accent,
    colorSuccess: colors.success,
    colorWarning: colors.warning,
    colorError: colors.danger,
    colorText: colors.ink,
    colorTextSecondary: colors.body,
    colorTextTertiary: colors.muted,
    colorBorder: colors.line,
    colorBorderSecondary: '#e8eef3',
    colorBgLayout: colors.layout,
    colorBgContainer: colors.surface,
    colorBgElevated: colors.surface,
    fontFamily,
    fontSize: 13,
    borderRadius: 6,
    borderRadiusLG: 8,
    controlHeight: 32,
    controlHeightSM: 26,
    lineWidth: 1,
    wireframe: false,
  },
}
