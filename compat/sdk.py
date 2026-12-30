from anthropic import Anthropic
from openai import OpenAI
from langgraph.graph import StateGraph, START, END
from typing import TypedDict

client = OpenAI()
messages = [{"role": "user", "content": "Ready?"}]
model = "gpt-4o"
assert client.chat.completions.create(model=model, messages=messages).choices[0].message.content == "OK"
assert client.responses.create(model=model, input="Ready?").output_text == "OK"
assert Anthropic().messages.create(model="claude-sonnet-4-6", messages=messages, max_tokens=10).content[0].text == "OK"


class State(TypedDict):
    text: str


def ask(state):
    response = client.chat.completions.create(model=model, messages=[{"role": "user", "content": state["text"]}])
    return {"text": response.choices[0].message.content}


graph = StateGraph(State)
graph.add_node("ask", ask)
graph.add_node("confirm", ask)
graph.add_edge(START, "ask")
graph.add_edge("ask", "confirm")
graph.add_edge("confirm", END)
assert graph.compile().invoke({"text": "Start"}) == {"text": "OK"}
