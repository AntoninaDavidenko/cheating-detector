from fastapi import FastAPI, HTTPException, Depends, Header, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from supabase import create_client, Client
from dotenv import load_dotenv
import os
from pydantic import BaseModel
from datetime import datetime
from typing import Optional, Dict

load_dotenv()

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "https://cheating-detection-frontend-841915079828.europe-west1.run.app",
        "https://*.run.app"
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

supabase: Client = create_client(
    os.getenv("SUPABASE_URL"),
    os.getenv("SUPABASE_SERVICE_KEY")
)

active_connections: Dict[str, WebSocket] = {}
session_monitors: Dict[str, dict] = {}


class RegisterRequest(BaseModel):
    email: str
    password: str
    username: str


class LoginRequest(BaseModel):
    email: str
    password: str


class CreateSessionRequest(BaseModel):
    calibration_data: Optional[dict] = None


class UpdateSessionRequest(BaseModel):
    status: Optional[str] = None
    cheating_attempts: Optional[int] = None
    duration_seconds: Optional[int] = None
    calibration_data: Optional[dict] = None


class CloudValidator:

    def __init__(self, session_id: str):
        self.session_id = session_id
        self.calibration_bounds = None
        self.warning_count = 0
        self.violation_start = None
        self.total_violations = 0
        self.is_ready = False

    def set_calibration_bounds(self, bounds: dict):
        self.calibration_bounds = bounds
        self.is_ready = True
        print(f"[CLOUD] Session {self.session_id}: Calibration bounds set")
        print(f"[CLOUD] Bounds: left={bounds['left']:.2f}, right={bounds['right']:.2f}, "
              f"top={bounds['top']:.2f}, bottom={bounds['bottom']:.2f}")

    def validate_gaze_position(self, x: float, y: float) -> dict:
        timestamp = datetime.now()

        if not self.is_ready or not self.calibration_bounds:
            return {'action': 'waiting_for_calibration'}

        bounds = self.calibration_bounds
        is_out_of_bounds = (
                x < bounds['left'] or
                x > bounds['right'] or
                y < bounds['top'] or
                y > bounds['bottom']
        )

        if is_out_of_bounds:
            if self.violation_start is None:
                self.violation_start = timestamp
                print(f"[CLOUD] Session {self.session_id}: Violation started at x={x:.2f}, y={y:.2f}")
                return {
                    'action': 'violation_started',
                    'position': {'x': x, 'y': y}
                }

            violation_duration = (timestamp - self.violation_start).total_seconds()

            if violation_duration >= 3.0:
                self.warning_count += 1
                self.total_violations += 1
                self.violation_start = None

                print(f"[CLOUD] Session {self.session_id}: WARNING #{self.warning_count} issued!")

                if self.warning_count >= 3:
                    print(f"[CLOUD] Session {self.session_id}: TERMINATED (max warnings)")
                    return {
                        'action': 'terminate',
                        'reason': 'max_warnings_exceeded',
                        'warning_count': self.warning_count,
                        'total_violations': self.total_violations
                    }
                else:
                    return {
                        'action': 'warn',
                        'warning_count': self.warning_count,
                        'duration': violation_duration
                    }
            else:
                return {
                    'action': 'violation_in_progress',
                    'duration': violation_duration,
                    'position': {'x': x, 'y': y}
                }
        else:
            if self.violation_start is not None:
                duration = (timestamp - self.violation_start).total_seconds()
                print(f"[CLOUD] Session {self.session_id}: Violation cancelled after {duration:.1f}s")
                self.violation_start = None
                return {
                    'action': 'violation_cancelled',
                    'duration': duration
                }

            return {'action': 'ok'}


async def get_current_user(authorization: str = Header(None)):
    if not authorization or not authorization.startswith('Bearer '):
        raise HTTPException(status_code=401, detail="Not authenticated")

    token = authorization.split('Bearer ')[1]

    try:
        user = supabase.auth.get_user(token)
        return user
    except Exception as e:
        raise HTTPException(status_code=401, detail="Invalid token")


@app.get("/")
async def root():
    return {"message": "Cheating Detection API", "status": "running"}


@app.get("/api/test-db")
async def test_db():
    try:
        result = supabase.table('sessions').select("count").execute()
        return {"status": "ok", "message": "Database connected"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database error: {str(e)}")


@app.get("/api/me")
async def get_me(user=Depends(get_current_user)):
    user_id = user.user.id
    profile = supabase.table('user_profiles').select("*").eq('id', user_id).execute()

    if not profile.data:
        raise HTTPException(status_code=404, detail="Profile not found")

    return profile.data[0]


@app.post("/api/sessions")
async def create_session(
        request: CreateSessionRequest = None,
        user=Depends(get_current_user)
):
    user_id = user.user.id

    try:
        session_data = {
            'user_id': user_id,
            'start_time': datetime.now().isoformat(),
            'status': 'in_progress',
            'cheating_attempts': 0,
            'calibration_data': request.calibration_data if request else None
        }

        result = supabase.table('sessions').insert(session_data).execute()
        return result.data[0]
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to create session: {str(e)}")

@app.patch("/api/sessions/{session_id}")
async def update_session(
        session_id: str,
        request: UpdateSessionRequest,
        user=Depends(get_current_user)
):
    try:
        update_data = {}

        if request.status:
            update_data['status'] = request.status
            if request.status in ['completed', 'terminated']:
                update_data['end_time'] = datetime.now().isoformat()

        if request.cheating_attempts is not None:
            update_data['cheating_attempts'] = request.cheating_attempts

        if request.duration_seconds is not None:
            update_data['duration_seconds'] = request.duration_seconds

        if request.calibration_data:
            update_data['calibration_data'] = request.calibration_data

        result = supabase.table('sessions').update(update_data).eq('id', session_id).execute()
        return result.data[0]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/sessions/{session_id}")
async def get_session(session_id: str, user=Depends(get_current_user)):
    try:
        result = supabase.table('sessions').select("*").eq('id', session_id).execute()

        if not result.data:
            raise HTTPException(status_code=404, detail="Session not found")

        return result.data[0]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/sessions")
async def get_user_sessions(user=Depends(get_current_user)):
    user_id = user.user.id

    try:
        result = supabase.table('sessions').select("*").eq('user_id', user_id).order('created_at', desc=True).execute()
        return result.data
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/sessions/{session_id}/status")
async def get_session_status(session_id: str, user=Depends(get_current_user)):
    if session_id in session_monitors:
        validator = session_monitors[session_id]['validator']
        return {
            'session_id': session_id,
            'warning_count': validator.warning_count,
            'total_violations': validator.total_violations,
            'is_ready': validator.is_ready,
            'status': 'active',
            'connected_at': session_monitors[session_id]['connected_at'].isoformat()
        }
    else:
        raise HTTPException(status_code=404, detail="Session not active in cloud monitoring")


@app.websocket("/ws/monitor/{session_id}")
async def websocket_monitor(websocket: WebSocket, session_id: str):

    await websocket.accept()
    active_connections[session_id] = websocket

    validator = CloudValidator(session_id)
    session_monitors[session_id] = {
        'validator': validator,
        'connected_at': datetime.now()
    }

    print(f"[CLOUD] Session {session_id} connected to cloud validation service")

    try:
        while True:
            data = await websocket.receive_json()

            if 'calibration_bounds' in data:
                validator.set_calibration_bounds(data['calibration_bounds'])
                await websocket.send_json({
                    'action': 'calibration_received',
                    'message': 'Cloud готов к мониторингу'
                })
                continue

            if 'x' in data and 'y' in data:
                result = validator.validate_gaze_position(
                    x=data['x'],
                    y=data['y']
                )

                await websocket.send_json(result)

    except WebSocketDisconnect:
        print(f"[CLOUD] Session {session_id} disconnected")

        if session_id in session_monitors:
            validator = session_monitors[session_id]['validator']

            try:
                supabase.table('sessions').update({
                    'cheating_attempts': validator.warning_count
                }).eq('id', session_id).execute()
                print(f"[CLOUD] Session {session_id} data saved: {validator.warning_count} warnings")
            except Exception as e:
                print(f"[CLOUD] Error saving session data: {e}")

            del session_monitors[session_id]

        if session_id in active_connections:
            del active_connections[session_id]

    except Exception as e:
        print(f"[CLOUD] WebSocket error for session {session_id}: {e}")
        if session_id in session_monitors:
            del session_monitors[session_id]
        if session_id in active_connections:
            del active_connections[session_id]


async def require_admin(user=Depends(get_current_user)):
    user_id = user.user.id

    profile = supabase.table('user_profiles').select("role").eq('id', user_id).execute()

    if not profile.data or profile.data[0]['role'] != 'admin':
        raise HTTPException(status_code=403, detail="Admin access required")

    return user


@app.get("/api/admin/sessions")
async def get_all_sessions(admin=Depends(require_admin)):
    try:
        sessions_result = supabase.table('sessions').select("*").order('created_at', desc=True).execute()

        users_result = supabase.table('user_profiles').select("id, username, email").execute()

        users_dict = {user['id']: user for user in users_result.data}

        sessions = []
        for session in sessions_result.data:
            user = users_dict.get(session['user_id'], {})

            sessions.append({
                'id': session['id'],
                'user_id': session['user_id'],
                'username': user.get('username', 'Неизвестно'),
                'user_email': user.get('email', ''),
                'start_time': session['start_time'],
                'end_time': session.get('end_time'),
                'duration_seconds': session.get('duration_seconds'),
                'cheating_attempts': session.get('cheating_attempts', 0),
                'status': session['status'],
                'created_at': session['created_at']
            })

        print(f"[ADMIN] Returning {len(sessions)} sessions")
        return sessions

    except Exception as e:
        print(f"[ADMIN] Error fetching sessions: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/sessions/{session_id}/close")
async def close_session_beacon(session_id: str, request: UpdateSessionRequest):

    try:
        update_data = {
            'end_time': datetime.now().isoformat()
        }

        if request.status:
            update_data['status'] = request.status

        if request.cheating_attempts is not None:
            update_data['cheating_attempts'] = request.cheating_attempts

        if request.duration_seconds is not None:
            update_data['duration_seconds'] = request.duration_seconds

        result = supabase.table('sessions').update(update_data).eq('id', session_id).execute()

        print(f"[SESSION] Session {session_id} closed via beacon")

        return {"status": "ok"}
    except Exception as e:
        print(f"[SESSION] Error closing session {session_id}: {e}")
        return {"status": "error", "message": str(e)}

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", 8080))
    uvicorn.run(app, host="0.0.0.0", port=port)