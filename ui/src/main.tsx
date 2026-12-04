import ReactDOM from 'react-dom/client'
import { App as AntdApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './theme/global.css'
import { WorkbenchApp } from './app/App'
import { createHost } from './app/host'
import { antdTheme } from './theme/antd'

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')

// 不使用 StrictMode：G6 画布与宿主连接只应初始化一次。
ReactDOM.createRoot(container).render(
  <ConfigProvider locale={zhCN} theme={antdTheme}>
    <AntdApp>
      <WorkbenchApp host={createHost()} />
    </AntdApp>
  </ConfigProvider>,
)
