function deriveStatus(stage) {
    if (stage.closedKind === "won") return "won";
    if (stage.closedKind === "lost") return "lost";
    return "open";
  }
  
  module.exports = { deriveStatus };