# The original Qwen3-4B as a GGUF: header and tokenizer of the Instruct-2507 file (same architecture), weights and template of the original.
import json, re, numpy as np, gguf
from gguf import GGUFReader, GGUFWriter, GGUFValueType as V
D="/tmp/ag/hf4b/"; src=GGUFReader("/tmp/ag/f16/q4b-f16.gguf")
w=GGUFWriter("/tmp/ag/f16/orig-f16.gguf","qwen3")
tmpl=json.load(open(D+"tokenizer_config.json"))["chat_template"]
for f in src.fields.values():
    if f.name.startswith("GGUF.") or f.name=="general.architecture" or f.name.startswith("general.base_model"): continue
    v=f.contents()
    if f.name=="tokenizer.chat_template": v=tmpl
    if f.name in("general.name","general.basename"): v="Qwen3-4B"
    if f.name in("general.version","general.finetune","general.license.link","general.repo_url"): continue
    t=f.types[0]; w.add_key_value(f.name,v,t,f.types[-1] if t==V.ARRAY else None)
idx=json.load(open(D+"index.json"))["weight_map"]; maps={}
def load(name):
    fn=idx[name]
    if fn not in maps:
        with open(D+fn,"rb") as f: n=int.from_bytes(f.read(8),"little"); h=json.loads(f.read(n))
        maps[fn]=(h,np.memmap(D+fn,np.uint8,"r",8+n))
    h,m=maps[fn]; i=h[name]; a,b=i["data_offsets"]; assert i["dtype"]=="BF16"
    return ((m[a:b].view(np.uint16).astype(np.uint32)<<16).view(np.float32)).reshape(i["shape"])
N={"self_attn.q_proj":"attn_q","self_attn.k_proj":"attn_k","self_attn.v_proj":"attn_v","self_attn.o_proj":"attn_output","self_attn.q_norm":"attn_q_norm","self_attn.k_norm":"attn_k_norm","mlp.gate_proj":"ffn_gate","mlp.up_proj":"ffn_up","mlp.down_proj":"ffn_down","input_layernorm":"attn_norm","post_attention_layernorm":"ffn_norm"}
def to(n):
    if n=="model.embed_tokens.weight": return "token_embd.weight"
    if n=="model.norm.weight": return "output_norm.weight"
    if n=="lm_head.weight": return "output.weight"
    m=re.match(r"model\.layers\.(\d+)\.(.+)\.weight",n); return f"blk.{m[1]}.{N[m[2]]}.weight"
have={to(n):n for n in idx}; print("extra",set(have)-{t.name for t in src.tensors},"missing",{t.name for t in src.tensors}-set(have))
diff=[]
for t in src.tensors:
    a=load(have[t.name]); assert list(a.shape)==[int(x) for x in reversed(t.shape)],(t.name,a.shape,t.shape)
    a=a.astype(np.float16 if t.tensor_type==gguf.GGMLQuantizationType.F16 else np.float32)
    if t.name=="blk.0.attn_q.weight": print("same as 2507?",np.array_equal(a,np.asarray(t.data).reshape(a.shape)))
    w.add_tensor(t.name,a)
w.write_header_to_file(); w.write_kv_data_to_file(); w.write_tensors_to_file(); w.close(); print("ok")
