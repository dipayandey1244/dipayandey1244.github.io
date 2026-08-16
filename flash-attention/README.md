# ⚡ FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness

> **Learning Lab Module — Technical Portfolio**  
> *An interactive, first-principles exploration of GPU memory hierarchy, online softmax tiling, kernel fusion, and activation recomputation powering modern LLM inference & training.*

---

## 📌 Overview

This repository contains a complete, interactive **Learning Lab** module on **FlashAttention** (Dao et al., NeurIPS 2022 / 2023 / 2024).

The module is designed for engineers, researchers, and technical leaders who need to:
1. **Explain** FlashAttention to product leaders, ML engineers, and systems architects.
2. **Defend** IO-aware algorithm design in top-tier AI/ML technical interviews (Google, Meta, OpenAI).
3. **Implement** minimal tiled online softmax attention from scratch in Python/PyTorch.
4. **Understand** GPU memory hierarchy bounds ($O(N^2) \to O(N)$ HBM accesses) and production Triton/CUDA implementations.

Live Web Application: [index.html](file:///Users/dipayan/Downloads/Personal%20Website/flash-attention/index.html)

---

## 🛠️ Key Topics Covered (20 Sections)

1. **One-Minute Intuition:** The Chef & Pantry analogy (SRAM counter vs HBM basement).
2. **Why This Problem Exists:** GPU memory wall, 2.0 TB/s HBM vs 19 TB/s SRAM bandwidth gap, $O(N^2)$ memory OOM crashes.
3. **Historical Context:** Evolution from Vaswani Transformer (2017) $\to$ Sparse/Approximate Attention (Longformer, Linformer) $\to$ FlashAttention (Dao et al., 2022).
4. **First-Principles Explanation:** Memory hierarchy, operational intensity, fused CUDA kernels.
5. **Mathematical Formulation & Proof:** Complete online softmax derivation ($m^{\text{new}}, l^{\text{new}}, O^{\text{new}}$ identity).
6. **Visual Mental Model & SRAM Visualizer:** Interactive step-by-step tile streaming matrix animation.
7. **Scratch Implementation:** Vectorized PyTorch implementation of tiled online softmax from scratch.
8. **Production Implementation:** Triton GPU kernel concepts, warp layouts, block sizing ($B_r, B_c \in \{64, 128\}$), and backward pass activation recomputation.
9. **Engineering Tradeoffs:** SRAM size vs tile dimension, $O(N^2) \to O(N)$ memory vs 15% extra backward FLOPs.
10. **Failure Modes & Edge Cases:** Large head dimension bounds ($d > 256$), non-power-of-2 sequence padding, numerical underflow/overflow.
11. **Experiments You Can Run:** PyTorch benchmarking scripts measuring peak VRAM (`torch.cuda.max_memory_allocated()`) and wall-clock latency across $N \in [1k, 64k]$.
12. **Real-World Examples:** Integration in HuggingFace `flash_attn_2`, PyTorch `torch.nn.functional.scaled_dot_product_attention`, vLLM, Megatron-LM.
13. **Product & Business Implications:** Enabling 128k+ long context windows, lowering inference cost per token by 3x-5x.
14. **Hyperscale Systems Usage:** RingAttention for distributed long context across GPUs, FlashDecoding for single-token generation decoding.
15. **Common Misconceptions:** Mythbusting ("Is it an approximation?", "Does it reduce FLOPs?", "Does it modify weights?").
16. **Interview Questions (Easy $\to$ Very Hard):** Curated questions with step-by-step solution breakdowns.
17. **Whiteboard Presentation Script:** 3-minute executive & interview whiteboard guide.
18. **Connections to Other Concepts:** Tiled GEMM, Welford's algorithm for running statistics, Gradient Checkpointing.
19. **Further Reading & Resources:** Citations to Tri Dao's papers, Horace He's GPU memory breakdown, and Triton docs.
20. **Final Mastery Checklist:** Synthesis checklist for self-assessment.

---

## 🧮 Core Mathematical Identity (Online Softmax)

Standard attention computes $S = Q K^T$ and $P = \text{softmax}(S)$ before multiplying by $V$, requiring $O(N^2)$ storage in HBM.

FlashAttention streams tiles $Q_i, K_j, V_j$ into fast SRAM and updates the running output vector $O^{(1)}$ using the online softmax identity when a new tile $2$ arrives:

$$m^{\text{new}} = \max(m^{(1)}, m^{(2)})$$

$$l^{\text{new}} = e^{m^{(1)} - m^{\text{new}}} \cdot l^{(1)} + e^{m^{(2)} - m^{\text{new}}} \cdot l^{(2)}$$

$$O^{\text{new}} = \frac{e^{m^{(1)} - m^{\text{new}}} \cdot l^{(1)}}{l^{\text{new}}} O^{(1)} + \frac{e^{m^{(2)} - m^{\text{new}}}}{l^{\text{new}}} P^{(2)} V^{(2)}$$

---

## 💻 Minimal PyTorch Scratch Code

```python
import torch
import math

def flash_attention_scratch(Q, K, V, block_size=64):
    N, d = Q.shape
    scale = 1.0 / math.sqrt(d)
    
    O = torch.zeros_like(Q)
    l = torch.zeros(N, 1)
    m = torch.full((N, 1), -float('inf'))
    
    Tr = math.ceil(N / block_size)
    Tc = math.ceil(N / block_size)
    
    for j in range(Tc):
        K_j = K[j*block_size : (j+1)*block_size]
        V_j = V[j*block_size : (j+1)*block_size]
        
        for i in range(Tr):
            Q_i = Q[i*block_size : (i+1)*block_size]
            O_i = O[i*block_size : (i+1)*block_size]
            l_i = l[i*block_size : (i+1)*block_size]
            m_i = m[i*block_size : (i+1)*block_size]
            
            S_ij = (Q_i @ K_j.T) * scale
            m_ij, _ = torch.max(S_ij, dim=-1, keepdim=True)
            P_ij = torch.exp(S_ij - m_ij)
            l_ij = torch.sum(P_ij, dim=-1, keepdim=True)
            
            m_new = torch.maximum(m_i, m_ij)
            alpha = torch.exp(m_i - m_new)
            beta = torch.exp(m_ij - m_new)
            
            l_new = alpha * l_i + beta * l_ij
            O_i_new = (alpha * l_i * O_i + beta * (P_ij @ V_j)) / l_new
            
            O[i*block_size : (i+1)*block_size] = O_i_new
            l[i*block_size : (i+1)*block_size] = l_new
            m[i*block_size : (i+1)*block_size] = m_new
            
    return O
```

---

## 🎯 Portfolio Mastery Synthesis

### 5 Things Demonstrated & Explainable:
1. Why standard attention is IO-bound by $O(N^2)$ HBM accesses rather than compute-bound.
2. How GPU memory hierarchy (19 TB/s SRAM vs 2 TB/s HBM bandwidth) dictates performance.
3. The exact mathematical derivation of online softmax tile accumulation.
4. Why activation recomputation in the backward pass saves wall-clock time despite extra FLOPs.
5. How FlashAttention-1, FlashAttention-2, and FlashAttention-3 evolve block streaming and GPU warp layouts.

### 5 Implementations:
1. Vectorized PyTorch tiled online softmax attention loop.
2. Online max and unnormalized sum statistical tracking.
3. Interactive HTML/JS SRAM memory tile simulator.
4. Interactive sequence length memory calculator ($512 \to 128k$).
5. Benchmark script profiling peak VRAM usage in PyTorch SDPA.

---

## 🚀 How to View
Open `index.html` in any web browser or host via GitHub Pages.

```bash
# Serve locally
npx serve .
# Or simply open index.html directly in Chrome/Safari/Firefox
```
