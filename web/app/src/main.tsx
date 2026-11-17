import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
// 読み込みの順（後ろが勝つ）: DADS のトークン → DADS の HTML 版の CSS → 作品のキーカラー → 画面の配置
import "@digital-go-jp/design-tokens/dist/tokens.css";
import "./vendor/dads/global.css";
import "./vendor/dads/components.css";
import "./theme.css";
import "./app.css";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
