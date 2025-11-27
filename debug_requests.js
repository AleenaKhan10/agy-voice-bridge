const express = require("express");
const app = express();

app.use(express.json());

app.post("/chat/completions", (req, res) => {
  console.log("=== FULL REQUEST ===");
  console.log("Headers:", JSON.stringify(req.headers, null, 2));
  console.log("Body:", JSON.stringify(req.body, null, 2));
  
  res.json({
    choices: [{
      message: { content: "test" },
      finish_reason: "stop"
    }]
  });
});

app.listen(8080, () => console.log("Debug server running"));
