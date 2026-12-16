# Novel Translator (Local Web UI)

Công cụ dịch truyện chữ Trung – Việt chạy hoàn toàn trên máy cá nhân, sử dụng **FastAPI + SQLite** ở backend và **React + Vite + Tailwind CSS** ở frontend. Hỗ trợ đồng thời **Gemini API** và **OpenAI-compatible API** (OpenAI, DeepSeek, Qwen, Ollama, LM Studio).

## Tính năng chính

* **Import & Tách chương tự động:** Hỗ trợ file `.txt` (tự nhận diện UTF-8, GB18030, Big5) và `.epub`; tùy chọn chuyển đổi Phồn thể sang Giản thể (`OpenCC`).
* **Ngữ cảnh 2 tầng & Từ điển thống nhất:**
  * Phân tích tự động các chương đầu (`Bootstrap`) để gợi ý `style_prompt` (hướng dẫn văn phong chung) và nạp thực thể ban đầu vào Glossary.
  * Lọc thuật ngữ & nhân vật theo từng đoạn bằng thuật toán Trie (`LongestMatchTrie`) để tiết kiệm token.
  * Truyền kèm tóm tắt 2 chương gần nhất cùng đoạn cuối bản dịch chương liền trước (`previous_tail`) để giữ liền mạch văn phong.
* **Pipeline dịch đa bước & QA:**
  * Tự động dịch vá các dòng còn sót chữ Hán (Pass 2), hỗ trợ tùy chọn chuốt đồng nhất toàn chương dài (Pass 3), và đồng bộ thay thế tên riêng hàng loạt trên tất cả chương đã dịch (`Global Replace`).
* **Dịch hàng loạt thời gian thực (SSE):** Theo dõi tiến độ từng chương trực tiếp trên giao diện web.
* **Biên tập song song & Đối chiếu Hán-Việt:** 3 cột đồng bộ cuộn (Raw | Hán-Việt | Bản dịch), bôi đen từ tiếng Trung để thêm nhanh vào từ điển Name, cảnh báo QA khi còn sót chữ Hán.
* **Xuất file:** Đóng gói ra `.txt` hoặc `.epub`.

## Cài đặt lần đầu

### 1. Cài đặt Backend (Python 3.11+)
```powershell
cd D:\Project\novel-translator\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
```

### 2. Cài đặt Frontend (Node.js 18+)
```powershell
cd D:\Project\novel-translator\frontend
npm install
```

### 3. (Tùy chọn) Nạp từ điển đối chiếu Hán-Việt
Nếu muốn hiển thị cột phiên âm Hán-Việt trong trình biên tập, chép file `ChinesePhienAmWords.txt` hoặc `PhienAm.txt` (mỗi dòng định dạng `ChữHán=phiên âm`) vào thư mục:
`D:\Project\novel-translator\backend\data\dicts\`

## Khởi chạy

Chạy bằng script hỗ trợ (mở 2 cửa sổ PowerShell cho Backend và Frontend):
```powershell
cd D:\Project\novel-translator
.\start-dev.ps1
```

Hoặc chạy thủ công từng phần:
* **Terminal 1 (Backend - cổng 8000):**
  ```powershell
  cd D:\Project\novel-translator\backend
  .\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
  ```
* **Terminal 2 (Frontend - cổng 5173):**
  ```powershell
  cd D:\Project\novel-translator\frontend
  npm run dev
  ```

Truy cập giao diện tại `http://localhost:5173`, vào biểu tượng **Cài đặt (bánh răng)** để nhập Gemini API Key hoặc cấu hình endpoint OpenAI/DeepSeek/Ollama.
