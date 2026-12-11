import * as React from "react"
import { Button } from "./button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "./card"
import { Input } from "./input"

const metrics = [
  ["dan", "本组段位"], ["rank", "当前名次"], ["score", "排位积分"], ["tickets", "挑战券"],
] as const

export function LeaguePanel() {
  return <Card id="league-panel">
    <CardHeader>
      <CardTitle>跨服积分赛</CardTitle>
      <CardAction className="self-center"><Button id="league-refresh" variant="outline" size="sm">刷新状态</Button></CardAction>
    </CardHeader>
    <CardContent>
      <dl className="league-metrics">
        {metrics.map(([key, label]) => <div key={key}><dt className="dim">{label}</dt><dd id={'league-' + key}>—</dd></div>)}
      </dl>
      <div className="bar league-summary">
        <Button id="league-buy" variant="outline" size="sm" disabled>购买 1 张挑战券</Button>
        <span className="league-auto-status" id="league-auto-status" />
        <p className="dim" id="league-season" />
      </div>
      <p className="dim" id="league-status" role="status" aria-live="polite">尚未同步</p>
      <details open id="league-editor" className="league-section">
        <summary>阵容与出战顺序</summary>
        <div id="league-editor-body" className="league-section-body" />
      </details>
      <details id="league-battles" className="league-section">
        <summary>对手与单场挑战</summary>
        <div className="league-section-body">
          <div className="bar">
            <Button id="league-opponents" variant="outline" size="sm" disabled>读取对手</Button>
            <Button id="league-reconcile" variant="outline" size="sm" hidden>核对待确认挑战</Button>
          </div>
          <div id="league-targets" className="league-items" />
          <div id="league-preview" className="league-items" aria-live="polite" />
        </div>
      </details>
      <details className="league-section" id="league-weekly">
        <summary>自动冲榜与周日策略</summary>
        <div className="league-section-body">
          <form id="league-settings-form" className="bar league-settings">
            <label className="league-climb-toggle"><input id="league-auto-climb" type="checkbox" defaultChecked disabled /> 常规自动冲榜</label>
            <label htmlFor="league-mode">周日目标</label>
            <select id="league-mode" disabled defaultValue="off">
              <option value="off">沿用常规设置</option><option value="promote">升段 · 冲第 1</option>
              <option value="hold">保段 · 第 21–60 名</option><option value="drop">降段 · 第 61–100 名</option>
            </select>
            <label htmlFor="league-start-time">周日开始时间</label>
            <Input id="league-start-time" type="time" defaultValue="22:00" required disabled />
            <Button id="league-settings-save" type="submit" variant="outline" size="sm" disabled>保存策略</Button>
          </form>
          <p className="dim">常规冲榜在开放时段使用已有挑战券。设定周日专门目标时，当天留券至开始时间（北京时间）。</p>
          <p className="dim" id="league-week-result" />
        </div>
      </details>
      <details id="league-reports-section" className="league-section">
        <summary>挑战战报</summary>
        <div className="league-section-body">
          <Button id="league-reports-refresh" variant="outline" size="sm" disabled>刷新战报</Button>
          <div id="league-reports" className="league-items" aria-live="polite" />
        </div>
      </details>
    </CardContent>
  </Card>
}
