import ReactDOM from "react-dom/client";
import App from "./App";
import { PlayerProvider } from "./player";
import "./styles.css";
import "./glass.css";
import "./glass-mode.css";
import "./flow-background.css";
import "./lyric-stage.css";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <PlayerProvider>
    <App />
  </PlayerProvider>,
);
