# Think tag folding

Folds literal `<thinking>`, `<thoughts>`, `<final_summary>` and `<assessment>` tag blocks that models occasionally leak into the assistant text channel. `<analysis>` and `<summary>` are deliberately left unfolded: their wrapper tags are removed and the enclosed result remains visible as ordinary text. Each block becomes a collapsed disclosure in the Chat view; click the row to expand it. Normal Markdown, reasoning rows and images are unchanged.

Enable or disable it from **Plugins**. It applies to existing Sessions without rewriting Session data.
