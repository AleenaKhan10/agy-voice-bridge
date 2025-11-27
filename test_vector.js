const OpenAI = require("openai");
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

async function test() {
  try {
    // Method 1: Try listing vector store files
    console.log("Files in vector store:");
    const files = await client.beta.vectorStores.files.list("vs_69235e12dfa88191a1e385f110cd102d");
    console.log(JSON.stringify(files.data, null, 2));
    
    // Method 2: Create a temporary assistant with vector store
    console.log("\nCreating test assistant with vector store...");
    const assistant = await client.beta.assistants.create({
      model: "gpt-4o-mini",
      tools: [{ type: "file_search" }],
      tool_resources: {
        file_search: {
          vector_store_ids: ["vs_69235e12dfa88191a1e385f110cd102d"]
        }
      }
    });
    
    console.log("Assistant created:", assistant.id);
    
    // Method 3: Create thread and search
    const thread = await client.beta.threads.create({
      messages: [{
        role: "user",
        content: "Find information about driver Andy123 incidents"
      }]
    });
    
    console.log("Thread created:", thread.id);
    
    const run = await client.beta.threads.runs.create(thread.id, {
      assistant_id: assistant.id
    });
    
    console.log("Run created:", run.id);
    
    // Wait for completion
    let runStatus = await client.beta.threads.runs.retrieve(thread.id, run.id);
    while (runStatus.status !== "completed" && runStatus.status !== "failed") {
      await new Promise(resolve => setTimeout(resolve, 1000));
      runStatus = await client.beta.threads.runs.retrieve(thread.id, run.id);
      console.log("Status:", runStatus.status);
    }
    
    // Get messages
    const messages = await client.beta.threads.messages.list(thread.id);
    console.log("\nSearch results:");
    console.log(JSON.stringify(messages.data[0].content, null, 2));
    
    // Cleanup
    await client.beta.assistants.del(assistant.id);
    
  } catch (err) {
    console.error("Error:", err.message);
  }
}

test();
