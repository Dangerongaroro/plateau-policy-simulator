// 3D 地図（WebGL）が描けないときの受け皿。条文の編集とまとめはそのまま使えることを伝える。
import { Component, type ReactNode } from "react";
import { Banner, Button } from "./dads.tsx";

export class WebGLBoundary extends Component<{ children: ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return (
      <Banner type="error" title="地図を表示できません" headingLevel={3} actions={<Button size="sm" onClick={() => { this.setState({ failed: false }); this.props.onRetry(); }}>地図を再読み込み</Button>}>
        <p>このブラウザではWebGLを使えない可能性があります。条文の編集とまとめは、そのまま使えます。</p>
      </Banner>
    );
    return this.props.children;
  }
}
